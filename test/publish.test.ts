import { afterEach, describe, expect, it } from "vitest";
import { Message, PublishError, RabbitMQClient } from "../src";
import { BrokerAdmin, createClient, uniq, waitFor } from "./helpers";

describe("RabbitMQClient publish", () => {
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

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.gracefulShutdown(100)));
    await admin.cleanup();
  });

  it("gives every message a messageId unless one is set", async () => {
    const c = await connectedClient();
    const queueName = uniq("q");
    admin.trackQueue(queueName);
    const ids: (string | undefined)[] = [];
    await c.subscribe("t.id", (m: Message) => void ids.push(m.messageId), {
      queueName,
      ackMode: "auto",
    });

    await c.publish("t.id", {});
    await c.publish("t.id", {}, { messageId: "mine" });

    await waitFor(() => ids.length === 2, { message: "both messages" });
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).toBe("mine");
  });

  it("rejects an unroutable mandatory message", async () => {
    const c = await connectedClient();

    await expect(c.publish("no.route", {}, { mandatory: true })).rejects.toBeInstanceOf(
      PublishError
    );
    // Without mandatory an unroutable message is accepted (normal for events nobody listens to).
    await expect(c.publish("no.route", {})).resolves.toBe(true);
  });

  it("keeps consumers running when a publish breaks its channel", async () => {
    const c = await connectedClient();
    const queueName = uniq("q");
    admin.trackQueue(queueName);
    const received: number[] = [];
    await c.subscribe<{ n: number }>("t.iso", (m) => void received.push(m.content.n), {
      queueName,
      ackMode: "auto",
    });
    let disconnects = 0;
    c.on("disconnected", () => disconnects++);

    // Missing exchange: the broker closes the channel this publish ran on (404).
    await expect(c.publish("t.iso", {}, {}, uniq("missing"))).rejects.toBeInstanceOf(PublishError);

    await c.publish("t.iso", { n: 1 });
    await waitFor(() => received.length === 1, { message: "delivery after the failed publish" });
    expect(disconnects).toBe(0);
  });

  it("adds getPublishHeaders() to every message, letting per-call headers win", async () => {
    const exchange = uniq("x");
    admin.trackExchange(exchange);
    const c = createClient({
      exchange,
      getPublishHeaders: () => ({ traceparent: "00-abc-def-01", "x-team": "core" }),
    });
    clients.push(c);
    await c.connect();
    const queueName = uniq("q");
    admin.trackQueue(queueName);
    const seen: Record<string, unknown>[] = [];
    await c.subscribe("t.trace", (m: Message) => void seen.push(m.options?.headers ?? {}), {
      queueName,
      ackMode: "auto",
    });

    await c.publish("t.trace", {}, { headers: { "x-team": "payments" } });

    await waitFor(() => seen.length === 1, { message: "delivery" });
    expect(seen[0]).toMatchObject({ traceparent: "00-abc-def-01", "x-team": "payments" });
  });

  it("throws PublishError when the broker is unreachable", async () => {
    const c = createClient({
      url: "amqp://localhost:1",
      exchange: uniq("x"),
      initialConnectionRetries: 0,
    });
    clients.push(c);
    await c.connect();

    await expect(c.publish("t", {})).rejects.toBeInstanceOf(PublishError);
  });
});
