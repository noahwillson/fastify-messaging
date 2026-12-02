import { afterEach, describe, expect, it } from "vitest";
import {
  MessageFailedEvent,
  MessageProcessedEvent,
  RabbitMQClient,
  RabbitMQConfig,
} from "../src";
import { BrokerAdmin, createClient, uniq, waitFor } from "./helpers";

describe("RabbitMQClient dead-letter tools and metrics", () => {
  const admin = new BrokerAdmin();
  const clients: RabbitMQClient[] = [];

  async function connectedClient(overrides: Partial<RabbitMQConfig> = {}) {
    const exchange = uniq("x");
    admin.trackExchange(exchange);
    const c = createClient({ exchange, ...overrides });
    clients.push(c);
    await c.connect();
    return c;
  }

  function queue() {
    const name = uniq("q");
    admin.trackQueue(name);
    return name;
  }

  /** Subscribe a handler that always fails, publish `count` messages, wait until all are parked. */
  async function park(c: RabbitMQClient, queueName: string, count: number) {
    await c.subscribe(
      `t.${queueName}`,
      () => {
        throw new Error("broken");
      },
      { queueName, ackMode: "auto" }
    );
    for (let n = 1; n <= count; n++) await c.publish(`t.${queueName}`, { n });
    const dlq = `${queueName}.dlq`;
    await waitFor(async () => (await admin.messageCount(dlq)) === count, { message: "parked" });
    return dlq;
  }

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.gracefulShutdown(100)));
    await admin.cleanup();
  });

  it("creates dead-letter queues as quorum queues", async () => {
    const c = await connectedClient();
    const dlq = await park(c, queue(), 1);

    // Redeclaring as classic is refused only if the existing queue is not classic.
    const ch = await admin.channel();
    ch.on("error", () => {});
    await expect(
      ch.assertQueue(dlq, { durable: true, arguments: { "x-queue-type": "classic" } })
    ).rejects.toThrow(/x-queue-type/);
  });

  it("never drops a parked message however often it is returned", async () => {
    const c = await connectedClient();
    const dlq = await park(c, queue(), 1);

    // 25 returns: past RabbitMQ 4's default quorum delivery limit (20), and on 3.x a single
    // return is enough to drop it if the queue were declared with x-delivery-limit -1.
    for (let i = 0; i < 25; i++) {
      await waitFor(async () => (await c.peekDeadLetters(dlq, 1)).length === 1, {
        message: `peek ${i + 1}`,
      });
    }
    await waitFor(async () => (await c.getQueueDepth(dlq)) === 1, { message: "still parked" });
  });

  it("creates classic dead-letter queues when asked", async () => {
    const c = await connectedClient({ deadLetterQueueType: "classic" });
    const dlq = await park(c, queue(), 1);

    const ch = await admin.channel();
    await expect(
      ch.assertQueue(dlq, { durable: true, arguments: { "x-queue-type": "classic" } })
    ).resolves.toBeTruthy();
    await ch.close();
  });

  it("peeks at parked messages without removing them", async () => {
    const c = await connectedClient();
    const queueName = queue();
    const dlq = await park(c, queueName, 2);

    const peeked = await c.peekDeadLetters(dlq, 5);

    expect(peeked.map((d) => d.content)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(peeked[0]).toMatchObject({
      routingKey: `t.${queueName}`,
      error: "broken",
      originalQueue: queueName,
      retryCount: 0,
    });
    // Peeked messages go back asynchronously on quorum queues.
    await waitFor(async () => (await c.getQueueDepth(dlq)) === 2, { message: "returned" });
    expect((await c.peekDeadLetters(dlq, 5)).map((d) => d.content)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("purges a dead-letter queue", async () => {
    const c = await connectedClient();
    const dlq = await park(c, queue(), 2);

    expect(await c.purgeDeadLetters(dlq)).toBe(2);
    expect(await c.getQueueDepth(dlq)).toBe(0);
  });

  it("keeps consuming when asked about a queue that does not exist", async () => {
    const c = await connectedClient();
    let disconnects = 0;
    c.on("disconnected", () => disconnects++);

    await expect(c.getQueueDepth(uniq("missing"))).rejects.toThrow();
    expect(c.isConnected()).toBe(true);
    expect(disconnects).toBe(0);
  });

  it("emits processed, retried and dead_lettered events", async () => {
    const c = await connectedClient();
    const queueName = queue();
    const processed: MessageProcessedEvent[] = [];
    const retried: MessageFailedEvent[] = [];
    const deadLettered: MessageFailedEvent[] = [];
    c.on("processed", (e) => processed.push(e));
    c.on("retried", (e) => retried.push(e));
    c.on("dead_lettered", (e) => deadLettered.push(e));
    admin.trackQueue(`${queueName}.retry.20`);
    await c.subscribe(
      "t.metrics",
      () => {
        throw new Error("nope");
      },
      { queueName, ackMode: "auto", retry: { delays: [20] } }
    );

    await c.publish("t.metrics", {}, { messageId: "m-1" });

    await waitFor(() => deadLettered.length === 1, { message: "dead_lettered event" });
    expect(retried).toEqual([
      {
        queue: queueName,
        routingKey: "t.metrics",
        messageId: "m-1",
        retryCount: 0,
        error: "nope",
        destination: `${queueName}.retry.20`,
      },
    ]);
    expect(deadLettered[0]).toMatchObject({ retryCount: 1, destination: `${queueName}.dlq` });
    expect(processed.map((p) => p.success)).toEqual([false, false]);
    expect(processed[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it("does not let a throwing metrics listener break message handling", async () => {
    const c = await connectedClient();
    const queueName = queue();
    c.on("processed", () => {
      throw new Error("metrics bug");
    });
    let handled = 0;
    await c.subscribe("t.badlistener", () => void handled++, { queueName, ackMode: "auto" });

    await c.publish("t.badlistener", {});
    await c.publish("t.badlistener", {});

    await waitFor(() => handled === 2, { message: "both handled" });
    expect(await admin.messageCount(queueName)).toBe(0);
  });
});
