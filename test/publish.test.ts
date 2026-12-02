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
