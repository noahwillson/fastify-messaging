import { afterEach, describe, expect, it } from "vitest";
import { Message, RabbitMQClient, SubscriptionError } from "../src";
import {
  BrokerAdmin,
  createClient,
  dropConnection,
  sleep,
  uniq,
  waitFor,
} from "./helpers";

describe("RabbitMQClient subscriptions", () => {
  const admin = new BrokerAdmin();
  const clients: RabbitMQClient[] = [];

  async function connectedClient() {
    const exchange = uniq("x");
    admin.trackExchange(exchange);
    const c = createClient({ exchange });
    clients.push(c);
    await c.connect();
    return c;
  }

  function queue(label = "q") {
    const name = uniq(label);
    admin.trackQueue(name);
    return name;
  }

  async function reconnect(c: RabbitMQClient) {
    let reconnected = false;
    c.onReconnect(() => (reconnected = true));
    dropConnection(c);
    await waitFor(() => reconnected, { message: "reconnect" });
  }

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.gracefulShutdown(100)));
    await admin.cleanup();
  });

  it("acknowledges messages in auto mode without killing the channel", async () => {
    const c = await connectedClient();
    const queueName = queue();
    const received: number[] = [];
    await c.subscribe<{ n: number }>("t.auto", (m) => void received.push(m.content.n), {
      queueName,
      ackMode: "auto",
    });
    let disconnects = 0;
    c.on("disconnected", () => disconnects++);

    await c.publish("t.auto", { n: 1 });
    await waitFor(() => received.length === 1, { message: "first message" });
    await c.publish("t.auto", { n: 2 });

    await waitFor(() => received.length === 2, { message: "second message" });
    expect(await admin.messageCount(queueName)).toBe(0);
    expect(disconnects).toBe(0);
  });

  it("rejects subscribe() when the broker refuses the queue, without a reconnect loop", async () => {
    const c = await connectedClient();
    const queueName = queue();
    const ch = await admin.channel();
    await ch.assertQueue(queueName, { arguments: { "x-max-length": 10 } });
    let disconnects = 0;
    c.on("error", () => {});
    c.on("disconnected", () => disconnects++);

    await expect(
      c.subscribe("t", () => {}, {
        queueName,
        ackMode: "manual",
        arguments: { "x-max-length": 5 },
      })
    ).rejects.toBeInstanceOf(SubscriptionError);

    // The 406 kills the channel once; the client recycles the connection once.
    await waitFor(() => disconnects === 1 && c.isConnected(), { message: "recovery" });
    await sleep(500);
    expect(disconnects).toBe(1);
  });

  it("keeps the subscription id valid across reconnects", async () => {
    const c = await connectedClient();
    const queueName = queue();
    let calls = 0;
    const id = await c.subscribe("t.stable", () => void calls++, {
      queueName,
      ackMode: "auto",
    });

    await reconnect(c);
    await c.unsubscribe(id);
    await c.publish("t.stable", {});
    await sleep(300);

    expect(calls).toBe(0);
  });

  it("does not restore a subscription that was unsubscribed while disconnected", async () => {
    const c = await connectedClient();
    const queueName = queue();
    let calls = 0;
    const id = await c.subscribe("t.gone", () => void calls++, {
      queueName,
      ackMode: "auto",
    });
    let reconnected = false;
    c.onReconnect(() => (reconnected = true));
    // The event, not polling: with fast reconnects the disconnected window can be shorter than a poll.
    const unsubscribed = new Promise<void>((resolve) =>
      c.on("disconnected", () => resolve(c.unsubscribe(id)))
    );

    dropConnection(c);
    await unsubscribed;
    await waitFor(() => reconnected, { message: "reconnect" });
    await c.publish("t.gone", {});
    await sleep(300);

    expect(calls).toBe(0);
  });

  it("restores fanout subscriptions under the same id", async () => {
    const c = await connectedClient();
    const eventType = uniq("fan");
    admin.trackExchange(`events.${eventType}`);
    const queueName = queue();
    let calls = 0;
    const id = await c.subscribeToFanout(eventType, () => void calls++, queueName, {
      ackMode: "auto",
    });

    await reconnect(c);
    await c.publishToFanout(eventType, {});
    await waitFor(() => calls === 1, { message: "fanout delivery after reconnect" });

    await c.unsubscribe(id);
    await c.publishToFanout(eventType, {});
    await sleep(300);
    expect(calls).toBe(1);
  });

  it("parks a failing message in <queue>.dlq instead of requeueing it forever", async () => {
    const c = await connectedClient();
    const queueName = queue();
    let calls = 0;
    await c.subscribe(
      "t.flaky",
      () => {
        calls++;
        throw new Error("poison");
      },
      { queueName, ackMode: "manual" }
    );

    await c.publish("t.flaky", {});

    await waitFor(async () => (await admin.messageCount(`${queueName}.dlq`)) === 1, {
      message: "parked",
    });
    expect(calls).toBe(1);
  });

  it("redelivers once on a temporary queue, then drops the message", async () => {
    const c = await connectedClient();
    let calls = 0;
    await c.subscribe(
      "t.temp",
      () => {
        calls++;
        throw new Error("poison");
      },
      { ackMode: "auto" }
    );

    await c.publish("t.temp", {});

    await waitFor(() => calls === 2, { message: "one redelivery" });
    await sleep(200);
    expect(calls).toBe(2);
  });

  it("applies arguments to fanout queues", async () => {
    const c = await connectedClient();
    const eventType = uniq("evt");
    admin.trackExchange(`events.${eventType}`);
    const queueName = queue();
    await c.subscribeToFanout(eventType, () => {}, queueName, {
      ackMode: "auto",
      arguments: { "x-max-length": 5 },
    });

    // Redeclaring with the same arguments only succeeds if the client set them.
    const ch = await admin.channel();
    await expect(
      ch.assertQueue(queueName, { durable: true, arguments: { "x-max-length": 5 } })
    ).resolves.toBeTruthy();
    await ch.close();
  });

  it("stops new deliveries during gracefulShutdown while it drains", async () => {
    const c = await connectedClient();
    const exchange = (c as any).rabbitConfig.exchange;
    const queueName = queue();
    const handled: number[] = [];
    let started = false;
    await c.subscribe<{ n: number }>(
      "t.drain",
      async (m) => {
        started = true;
        await sleep(300);
        handled.push(m.content.n);
      },
      { queueName, ackMode: "auto" }
    );
    await c.publish("t.drain", { n: 1 });
    await waitFor(() => started, { message: "first message started" });

    const shutdown = c.gracefulShutdown(2000);
    await sleep(50);
    const ch = await admin.channel();
    ch.publish(exchange, "t.drain", Buffer.from(JSON.stringify({ n: 2 })));
    await ch.close();
    await shutdown;

    expect(handled).toEqual([1]);
    expect(await admin.messageCount(queueName)).toBe(1);
  });

  it("does not double-ack when a manual handler acks and then throws", async () => {
    const c = await connectedClient();
    const queueName = queue();
    const received: number[] = [];
    await c.subscribe<{ n: number }>(
      "t.ackthrow",
      async (m) => {
        received.push(m.content.n);
        await m.ack();
        throw new Error("after ack");
      },
      { queueName, ackMode: "manual" }
    );
    let disconnects = 0;
    c.on("disconnected", () => disconnects++);

    await c.publish("t.ackthrow", { n: 1 });
    await waitFor(() => received.length === 1, { message: "first" });
    await c.publish("t.ackthrow", { n: 2 });
    await waitFor(() => received.length === 2, { message: "second" });

    expect(received).toEqual([1, 2]);
    expect(disconnects).toBe(0);
  });
});
