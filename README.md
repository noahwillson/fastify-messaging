# fastify-messaging

A flexible, extensible messaging framework for Fastify, Express and plain Node.js microservices that abstracts away the specific message broker implementation.

[![npm version](https://img.shields.io/npm/v/fastify-messaging.svg)](https://www.npmjs.com/package/fastify-messaging)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/%3C%2F%3E-TypeScript-blue)](https://www.typescriptlang.org/)

## Table of Contents

1. [Features](#features)
2. [Installation](#installation)
   - [Usage with Express](#usage-with-express)
   - [Usage with plain Node.js](#usage-with-plain-nodejs)
3. [Quick Start](#quick-start)
   - [Publisher Service](#publisher-service)
   - [Consumer Service](#consumer-service)
4. [API Reference](#api-reference)
   - [MessagingClient](#messagingclient)
   - [RabbitMQClient](#rabbitmqclient)
   - [fastifyMessaging](#fastifymessaging)
5. [Publishing Messages](#publishing-messages)
6. [Subscribing to Messages](#subscribing-to-messages)
7. [Advanced Features](#advanced-features)
   - [Fanout Exchanges](#fanout-exchanges)
   - [Custom Exchanges](#custom-exchanges)
   - [Dead Letter Exchanges](#dead-letter-exchanges-dlx)
   - [Retrying Failed Messages](#retrying-failed-messages)
   - [Event Handling](#event-handling)
   - [Graceful Shutdown](#graceful-shutdown)
8. [Topic Patterns (RabbitMQ)](#topic-patterns-rabbitmq)
9. [Error Handling](#error-handling)
10. [Creating a Custom Provider](#creating-a-custom-provider)
11. [Best Practices](#best-practices)
12. [Important Updates and Best Practices](#important-updates-and-best-practices)
13. [Why Use This Package?](#why-use-this-package)
14. [Contributing](#contributing)
15. [License](#license)
16. [Acknowledgments](#acknowledgments)

## Features

- Abstract messaging interface that can be implemented by different providers
- Built-in RabbitMQ implementation with advanced features:
  - Multiple exchange types (topic, fanout)
  - Dead Letter Exchange (DLX) integration with configurable routing keys
  - Connection resilience with automatic recovery
  - Custom exchange support for multi-application scenarios
  - Configurable logging levels
  - Event-driven connection lifecycle management
  - Graceful shutdown handling
- Fastify plugin (Fastify 4 and 5) and Express adapter (Express 4 and 5); also usable from plain Node.js
- Delayed retries with dead-lettering and replay of failed messages
- TypeScript support with generics for message types
- Automatic reconnection with configurable intervals and exponential backoff
- Message TTL and priority support
- Manual/Auto message acknowledgment modes
- Prefetch configuration for message processing rate
- Dynamic exchange and queue name configuration
- Subscription management with queue options
- **New Features:**
  - **Reconnect Callback:** Set a callback function to be executed when the messaging client reconnects.
  - **Logging Levels:** Configurable logging levels for better observability.
  - **Dynamic Queue Creation:** Create dynamic queues for microservices.
  - **Subscription with DLX:** Subscribe to messages with Dead Letter Exchange (DLX) support.
  - **Fanout Exchange Subscription:** Subscribe to events from a fanout exchange using a dynamic queue.

## Installation

```bash
npm install fastify-messaging
```

Pick the entry point for your framework. Only the Fastify ones load Fastify:

| Import | Contains | Use it for |
|---|---|---|
| `fastify-messaging` | core + Fastify plugin | Fastify (unchanged, existing code keeps working) |
| `fastify-messaging/fastify` | core + Fastify plugin | Fastify |
| `fastify-messaging/express` | core + Express adapter | Express |
| `fastify-messaging/core` | `RabbitMQClient`, types, errors | plain Node.js workers, scripts, other frameworks |

`fastify` and `express` are optional peer dependencies: install the one you use.

## Usage with Express

```typescript
import express from "express";
import { expressMessaging, RabbitMQClient } from "fastify-messaging/express";

const app = express();
const client = new RabbitMQClient({ url: "amqp://localhost", exchange: "orders" });

// Connects, then exposes the API as app.locals.messaging and req.messaging.
// Call it before registering routes that use req.messaging.
const messaging = await expressMessaging(app, {
  client,
  requireConnection: true, // reject if RabbitMQ is unreachable (default false)
  logger: console, // any pino/winston/console-style logger
});

await messaging.subscribe("order.created", async (msg) => {
  console.log("new order", msg.content);
}, { queueName: "billing.orders", ackMode: "auto" });

app.post("/orders", express.json(), async (req, res) => {
  await req.messaging.publish("order.created", req.body);
  res.status(202).end();
});

app.get("/health", (req, res) => {
  res.json(req.messaging.getConnectionStatus());
});

const server = app.listen(3000);

// Express has no shutdown hook: finish in-flight messages on SIGTERM.
process.on("SIGTERM", () => {
  server.close(() => void messaging.shutdown().then(() => process.exit(0)));
});
```

## Usage with plain Node.js

```typescript
import { RabbitMQClient } from "fastify-messaging/core";

const client = new RabbitMQClient({ url: "amqp://localhost", exchange: "orders" });
client.on("error", (err) => console.error(err));

await client.connect(); // never rejects; check client.isConnected() to fail fast

await client.subscribe("order.created", async (msg) => {
  console.log(msg.content);
}, { queueName: "worker.orders", ackMode: "auto", retry: { delays: [5000, 60000] } });

process.on("SIGTERM", async () => {
  await client.gracefulShutdown();
  process.exit(0);
});
```

A client does not keep the process alive by itself: only its open connection or pending
reconnect attempts do, so short scripts can exit once they call `close()` or
`gracefulShutdown()`.

## Quick Start

### Publisher Service

```typescript
import Fastify from "fastify";
import { RabbitMQClient, fastifyMessaging } from "fastify-messaging";

async function start() {
  const fastify = Fastify();

  // Create a RabbitMQ client
  const messagingClient = new RabbitMQClient({
    url: process.env.RABBITMQ_URL || "amqp://localhost",
    exchange: "events",
    exchangeType: "topic",
    prefetch: 10,
    heartbeat: 60,
    deadLetterExchange: "events.dlx",
    deadLetterQueue: "events.dlq",
  });

  // Set up event handlers BEFORE registering the plugin
  messagingClient.on("connected", () => {
    fastify.log.info("Connected to RabbitMQ");
  });

  messagingClient.on("error", (error) => {
    fastify.log.error("RabbitMQ error:", error);
  });

  // Register the messaging plugin
  await fastify.register(fastifyMessaging, {
    client: messagingClient,
  });

  // Example route that publishes an event
  fastify.post("/orders", async (request, reply) => {
    const order = request.body as any;

    try {
      // Publish event with proper error handling
      await fastify.messaging.publish("order.created", {
        id: order.id,
        customerId: order.customerId,
        amount: order.amount,
        timestamp: new Date().toISOString(),
      });

      return { success: true, orderId: order.id };
    } catch (error) {
      fastify.log.error("Failed to publish order event:", error);
      reply.code(500);
      return { success: false, error: "Failed to process order" };
    }
  });

  await fastify.listen({ port: 3000 });
}

start().catch(console.error);
```

### Consumer Service

```typescript
import Fastify from "fastify";
import { RabbitMQClient, fastifyMessaging } from "fastify-messaging";

interface OrderCreatedEvent {
  id: string;
  customerId: string;
  amount: number;
  timestamp: string;
}

async function start() {
  const fastify = Fastify();

  // Create a RabbitMQ client
  const messagingClient = new RabbitMQClient({
    url: process.env.RABBITMQ_URL || "amqp://localhost",
    exchange: "events",
    exchangeType: "topic",
    prefetch: 10,
    heartbeat: 60,
    deadLetterExchange: "events.dlx",
    deadLetterQueue: "events.dlq",
  });

  // Set up event handlers BEFORE registering the plugin
  messagingClient.on("connected", () => {
    fastify.log.info("Connected to RabbitMQ");
  });

  messagingClient.on("error", (error) => {
    fastify.log.error("RabbitMQ error:", error);
  });

  // Register the messaging plugin
  await fastify.register(fastifyMessaging, {
    client: messagingClient,
  });

  // Subscribe to events
  const subscriptionId = await fastify.messaging.subscribe<OrderCreatedEvent>(
    "order.created",
    async (message) => {
      try {
        const order = message.content;
        fastify.log.info(
          `Processing order ${order.id} for customer ${order.customerId}`
        );

        // Process the order...

        // Acknowledge successful processing
        await message.ack();
      } catch (error) {
        fastify.log.error("Error processing order:", error);

        // Choose appropriate action based on error type
        if (error.name === "ValidationError") {
          // Don't requeue for data validation errors
          await message.nack(false);
        } else {
          // Requeue for possible transient errors
          await message.nack(true);
        }
      }
    },
    {
      queueName: "order-service-queue",
      durable: true,
      ackMode: "manual",
    }
  );

  // Handle DLX messages (failed messages)
  await fastify.messaging.subscribe(
    "failed.order.created",
    async (message) => {
      const headers = message.options?.headers || {};
      fastify.log.warn(`Processing failed order: ${message.content.id}`);
      fastify.log.warn(`Error reason: ${headers["x-error"]}`);

      // Process failed message (store in DB, alert, etc.)
      await message.ack();
    },
    {
      queueName: "events.dlq",
      durable: true,
      ackMode: "manual",
    }
  );

  await fastify.listen({ port: 3001 });
}

start().catch(console.error);
```

## API Reference

### MessagingClient

Abstract class that defines the messaging interface.

#### Methods

- `connect()`: Connect to the messaging system
- `publish<T>(topic: string, message: T, options?: MessageOptions)`: Publish a message; resolves once the broker confirmed it, throws `PublishError` otherwise
- `subscribe<T>(topic: string, handler: MessageHandler<T>, options?: SubscriptionOptions)`: Subscribe to messages
- `unsubscribe(subscriptionId: string)`: Unsubscribe from messages
- `close()`: Close the connection
- `on(event: RabbitMQEvents, listener)`: Listen to connection events
- `onReconnect(callback)`: Set reconnection callback
- `setLogLevel(level)`: Configure logging verbosity
- `publishToFanout(eventType, message, options)`: Publish to fanout exchange
- `subscribeToFanout(eventType, handler, queueName, options)`: Subscribe to fanout exchange
- `subscribeWithDLX(topic, handler, dlxExchange, dlxQueue, options)`: Subscribe with DLX
- `gracefulShutdown(timeout)`: Gracefully shutdown connection

### RabbitMQClient

Implementation of `MessagingClient` for RabbitMQ.

#### Constructor Options

```typescript
interface RabbitMQConfig {
  url: string;
  exchange: string;
  exchangeType?: "direct" | "topic" | "fanout" | "headers";
  prefetch?: number;
  vhost?: string;
  heartbeat?: number; // seconds, default 60
  connectionTimeout?: number;
  frameMax?: number; // default 131072 (RabbitMQ 4.1+ rejects values below 8192)
  maxReconnectAttempts?: number; // default 10
  reconnectInterval?: number; // delay before the first reconnect in ms, default 2000
  reconnectBackoffMultiplier?: number; // default 2
  maxReconnectDelay?: number; // default 30000
  getExchangeName?: (eventType: string) => string;
  getQueueName?: (eventType: string, queueName?: string) => string;
  queueOptions?: {
    durable?: boolean;
    exclusive?: boolean;
    autoDelete?: boolean;
    arguments?: any;
  };
  deadLetterExchange?: string;
  deadLetterQueue?: string;
  deadLetterRoutingKey?: string; // Routing key for binding DLQ to DLX
  deadLetterTtl?: number; // ms; dead-lettered messages older than this are DELETED permanently
  deadLetterQueueType?: "quorum" | "classic"; // default "quorum"
  getPublishHeaders?: () => Record<string, string | number | boolean>; // e.g. trace context
  exchangeOptions?: {
    alternateExchange?: string;
    arguments?: any;
    durable?: boolean;
    internal?: boolean;
    autoDelete?: boolean;
  };
  initialConnectionRetries?: number; // Number of initial connection attempts
  initialConnectionDelay?: number; // Delay between initial connection attempts in ms
}
```

#### Example

```typescript
const client = new RabbitMQClient({
  url: "amqp://localhost",
  exchange: "events",
  exchangeType: "topic",
  prefetch: 10,
  reconnectInterval: 5000,
});

await client.connect();
```

### fastifyMessaging

Fastify plugin that integrates a messaging client with Fastify. Supports Fastify 4 and 5.

#### Options

```typescript
interface FastifyMessagingOptions {
  client: MessagingClient;
  requireConnection?: boolean; // fail app.ready()/listen() if the broker is unreachable (default false)
  useFastifyLogger?: boolean; // send client logs to fastify.log unless the client has a logger (default true)
  shutdownTimeout?: number; // ms to wait for in-flight messages on app.close() (default 5000)
}
```

By default the app boots even when RabbitMQ is down, and the client keeps reconnecting in
the background. Set `requireConnection: true` to fail fast instead.

#### Example

```typescript
import { fastifyMessaging, FastifyMessagingOptions } from "fastify-messaging";

await fastify.register(fastifyMessaging, {
  client: messagingClient,
  requireConnection: true,
} satisfies FastifyMessagingOptions);

// Health check
fastify.get("/health", async () => fastify.messaging.getConnectionStatus());
```

`fastify.messaging` exposes `publish`, `publishToFanout`, `subscribe`, `subscribeToFanout`,
`subscribeWithDLX`, `unsubscribe`, `onReconnect`, `isConnected`, `getConnectionStatus` and the
underlying `client`.

#### Logging

Any client accepts a `logger` with `info`/`warn`/`error` methods (pino, winston or console),
via the `logger` config option or `client.setLogger()`. Inside Fastify the plugin uses
`fastify.log` automatically.

### Message Types

```typescript
// Message handler function
interface MessageHandler<T = any> {
  (message: Message<T>): Promise<void> | void;
}

// Message object passed to handlers
interface Message<T = any> {
  content: T; // The parsed message content
  routingKey: string; // The routing key/topic
  options?: MessageOptions; // Message metadata
  originalMessage?: any; // Provider-specific message object
}

// Options for publishing messages
interface MessageOptions {
  headers?: Record<string, string | number | boolean>;
  contentType?: string;
  contentEncoding?: string;
  persistent?: boolean;
  expiration?: string | number;
  priority?: number;
  correlationId?: string;
  replyTo?: string;
  messageId?: string;
  timestamp?: number;
  [key: string]: any;
  expiration?: string | number; // Message TTL
  priority?: number; // 0-9 priority levels
}

// Options for subscribing to messages
interface SubscriptionOptions {
  queueName?: string;
  exclusive?: boolean;
  durable?: boolean;
  autoDelete?: boolean;
  prefetch?: number;
  ackMode: "auto" | "manual";
  exchangeName?: string; // Custom exchange name to override the default
  exchangeType?: "direct" | "topic" | "fanout" | "headers"; // Exchange type for custom exchange
  dlxRoutingKey?: string; // Routing key for binding DLQ to DLX (for subscribeWithDLX)
  arguments?: {
    "x-message-ttl"?: number;
    "x-expires"?: number;
    "x-max-length"?: number;
    "x-max-length-bytes"?: number;
    "x-overflow"?: "drop-head" | "reject-publish";
    "x-dead-letter-exchange"?: string;
    "x-dead-letter-routing-key"?: string;
    "x-single-active-consumer"?: boolean;
    "x-max-priority"?: number;
    [key: string]: any;
  };
}
```

## Publishing Messages

```typescript
// Basic publishing
await fastify.messaging.publish("user.created", {
  id: "123",
  name: "John Doe",
  email: "john@example.com",
});

// Publishing with options
await fastify.messaging.publish(
  "order.shipped",
  {
    orderId: "456",
    trackingNumber: "TRACK123",
  },
  {
    persistent: true,
    priority: 5,
    headers: {
      "x-retry-count": 0,
    },
  }
);
```

`publish()` resolves only after RabbitMQ confirmed the message, and throws `PublishError` when
the broker is unreachable or rejects it. Every message gets a `messageId` (a UUID unless you
pass one), so consumers can skip duplicates after a redelivery.

By default a message that no queue is bound for is accepted and dropped (normal for events
nobody subscribes to yet). Pass `mandatory: true` to get a `PublishError` instead:

```typescript
await fastify.messaging.publish("payment.captured", payment, { mandatory: true });
```

Publishing uses its own channel, separate from consumers: a publish error that makes RabbitMQ
close a channel (for example publishing to an exchange that does not exist) fails only that
`publish()` call, and the channel is reopened on the next one.

## Subscribing to Messages

```typescript
// Basic subscription
const subscriptionId = await fastify.messaging.subscribe(
  "user.created",
  async (message) => {
    console.log(`User created: ${message.content.id}`);
  }
);

// Subscription with a named queue (for persistent subscriptions)
const orderSubscriptionId = await fastify.messaging.subscribe(
  "order.*.created",
  async (message) => {
    console.log(`Order created: ${message.content.id}`);
  },
  {
    queueName: "order-processing-service",
    durable: true,
  }
);

// Unsubscribing
await fastify.messaging.unsubscribe(subscriptionId);
```

## Advanced Features

### Fanout Exchanges

```typescript
// Publish to a fanout exchange
await client.publishToFanout("broadcast", { message: "Hello everyone!" });

// Subscribe to a fanout exchange
await client.subscribeToFanout(
  "broadcast",
  async (msg) => {
    console.log("Received broadcast:", msg.content);
  },
  "broadcast_queue"
);
```

### Custom Exchanges

The RabbitMQ client supports working with multiple exchanges in a single client instance, which is useful for multi-application scenarios:

```typescript
// Create a client with a default exchange
const client = new RabbitMQClient({
  url: "amqp://localhost",
  exchange: "main-exchange",
  exchangeType: "topic",
});

// Subscribe to the default exchange
await client.subscribe("orders.created", async (msg) => {
  console.log("Order created:", msg.content);
});

// Subscribe to a different exchange
await client.subscribe(
  "payments.processed",
  async (msg) => {
    console.log("Payment processed:", msg.content);
  },
  {
    ackMode: "manual",
    exchangeName: "payments-exchange", // Custom exchange name
    exchangeType: "topic", // Exchange type (optional)
  }
);
```

Key features:

- **Automatic Exchange Creation**: Custom exchanges are automatically created if they don't exist
- **Exchange Type Control**: Specify the exchange type for custom exchanges
- **Multiple Applications**: Use a single client to interact with multiple exchanges
- **Consistent Configuration**: Exchange options from the main config are applied to custom exchanges

### Dead Letter Exchanges (DLX)

Dead Letter Exchanges provide a mechanism to handle messages that cannot be processed successfully. The RabbitMQ client supports comprehensive DLX configuration with the following features:

#### Basic DLX Configuration

Configure DLX globally when creating the client:

```typescript
const client = new RabbitMQClient({
  url: "amqp://localhost",
  exchange: "main-exchange",
  deadLetterExchange: "dlx.example",
  deadLetterQueue: "dlq.example",
  deadLetterRoutingKey: "#", // Optional: Routing key for binding DLQ to DLX
});
```

#### Per-Subscription DLX Configuration

```typescript
await client.subscribeWithDLX(
  "payment.process",
  async (msg) => {
    // Process payment
    if (!isValid(msg.content)) {
      // Message will be sent to DLQ when rejected
      msg.nack(false); // false = don't requeue
    }
  },
  "payments_dlx", // DLX name
  "payments_dlq", // DLQ name
  {
    queueName: "payments",
    dlxRoutingKey: "payments.#", // Optional: Custom routing key for binding DLQ to DLX
    ackMode: "manual",
  }
);
```

#### Advanced DLX Features

- **Configurable Routing Keys**: Control how messages are routed to and within the DLX
- **Error Details**: Messages the client dead-letters after a handler error carry `x-error`, `x-error-stack`, `x-failed-at`, `x-original-routing-key` and `x-retry-count` headers
- **Custom Exchange Types**: DLX uses topic exchange type for flexible routing patterns
- **Microservice Isolation**: Each service can have its own DLQ with specific routing patterns

#### Processing Failed Messages

```typescript
// Consume from the DLQ to handle failed messages
await client.subscribe(
  "#", // Match all routing keys
  async (msg) => {
    console.log("Failed message:", msg.content);
    console.log("Original routing key:", msg.options?.headers?.["x-original-routing-key"]);

    // Process failed message or log it
    msg.ack();
  },
  {
    ackMode: "manual",
    queueName: "dlq.example", // Name of your DLQ
  }
);
```

### Retrying Failed Messages

A dead-letter queue only parks messages; RabbitMQ never retries them by itself. To retry a
failing handler with a delay before giving up, pass `retry`:

```typescript
await client.subscribe(
  "order.created",
  async (msg) => {
    console.log(`attempt ${msg.retryCount! + 1}`);
    await processOrder(msg.content); // throwing triggers a retry
  },
  {
    queueName: "billing.orders", // required with retry
    ackMode: "auto",
    retry: {
      delays: [5_000, 30_000, 300_000], // 3 retries: after 5s, 30s, 5min
      nonRetryable: (err) => err instanceof ValidationError, // skip retries
    },
  }
);
```

How it works:

- For each delay the client declares `<queueName>.retry.<delay>`, a queue with that TTL whose
  expired messages go straight back to `<queueName>` (via the default exchange, so other
  queues bound to the same routing key never receive the retry).
- `msg.retryCount` is `0` on the first delivery and grows with each retry.
- When retries are exhausted, the error is non-retryable, or the body is not valid JSON, the
  message is dead-lettered with error headers: to the `subscribeWithDLX` exchange, else
  `retry.deadLetterQueue`, else the global `deadLetterExchange`, else `<queueName>.dlq`.
  Error headers are capped (`x-error` 1000 chars, `x-error-stack` 2000).
- Copies are published with publisher confirms and as `mandatory`: the original is acked only
  after the broker confirmed the copy reached a queue. If it reaches none (for example a
  `deadLetterExchange` with no queue bound), the original is requeued and an error is logged on
  every attempt, so fix the binding.

Retry works with `subscribe`, `subscribeToFanout` and `subscribeWithDLX`, in both ack modes.
In `manual` mode it applies when the handler throws before calling `ack`/`nack`/`reject`.

Once the cause is fixed, move parked messages back with a fresh retry budget:

```typescript
const moved = await client.replayDeadLetters("billing.orders.dlq", { limit: 1000 });
```

A replay moves at most the messages that were parked when it started, so it ends even if they
fail again.

Without `retry` or a DLX, a failing message on a named queue is parked in `<queueName>.dlq`
right away (no endless requeue loop); every named subscription gets that queue. On a
temporary queue (no `queueName`) it is redelivered once, then dropped with an error log.

#### Inspecting dead-letter queues

```typescript
await client.getQueueDepth("billing.orders.dlq"); // number of parked messages, e.g. for alerts
await client.peekDeadLetters("billing.orders.dlq", 20); // [{ content, error, failedAt, retryCount, originalQueue, ... }]
await client.purgeDeadLetters("billing.orders.dlq"); // deletes them all permanently; returns the count
```

`peekDeadLetters` leaves the messages in the queue, in order. These run on a separate channel,
so asking about a queue that does not exist throws without affecting your consumers.

#### Dead-letter queue type

Dead-letter queues the client creates are **quorum queues** (replicated across the cluster,
so parked messages survive losing a node) with no delivery limit, so peeks and failed replays
never drop a parked message. Works on RabbitMQ 3.10+ (tested on 3.13 and 4.1; the client picks
the right arguments for each). Set `deadLetterQueueType: "classic"` to opt out. Like retention,
this applies only when a DLQ is first created; existing ones keep their type.

#### Dead-letter retention

Dead-letter queues keep messages until you replay or purge them. To cap that, set
`deadLetterTtl` (ms) on the client. Expired messages are **deleted permanently**, so replay
anything you need before then:

```typescript
new RabbitMQClient({ url, exchange: "events", deadLetterTtl: 14 * 24 * 60 * 60 * 1000 }); // 14 days
```

It applies to every DLQ the client creates (the global `deadLetterQueue`, `subscribeWithDLX`
queues and `<queueName>.dlq`), but only when the queue is first created: RabbitMQ does not
allow changing queue arguments later, so an existing DLQ keeps its old settings. For those,
or to change the TTL later, use a policy:

```bash
rabbitmqctl set_policy dlq-retention "\.dlq$" '{"message-ttl":1209600000}' --apply-to queues
```

### Event Handling

```typescript
client.on("connected", () => console.log("Connected to RabbitMQ"));
client.on("error", (err) => console.error("RabbitMQ error:", err));
client.on("reconnected", () => console.log("Reconnected successfully"));
client.on("connection_permanently_down", () =>
  console.log("RabbitMQ connection is permanently down")
);
```

### Metrics

Every handled message emits `processed`; failures also emit `retried` or `dead_lettered`.
Wire them to your metrics library (a listener that throws is logged and ignored).
`dead_lettered` covers messages this client moves; messages the broker dead-letters on its own
(a queue's `x-message-ttl` or `x-max-length`) never pass through the client, so alert on
`getQueueDepth()` of the DLQ as well.

```typescript
import { MessageFailedEvent, MessageProcessedEvent } from "fastify-messaging";

client.on("processed", (e: MessageProcessedEvent) => {
  // { queue, routingKey, messageId, durationMs, success }
  handlerDuration.observe({ queue: e.queue, success: String(e.success) }, e.durationMs);
});
client.on("retried", (e: MessageFailedEvent) => retries.inc({ queue: e.queue }));
client.on("dead_lettered", (e: MessageFailedEvent) => {
  // { queue, routingKey, messageId, retryCount, error, destination }
  deadLettered.inc({ queue: e.queue });
});
```

### Tracing

`getPublishHeaders` adds headers to every published message, e.g. OpenTelemetry context:

```typescript
import { context, propagation } from "@opentelemetry/api";

new RabbitMQClient({
  url,
  exchange: "events",
  getPublishHeaders: () => {
    const headers: Record<string, string> = {};
    propagation.inject(context.active(), headers);
    return headers;
  },
});
```

Consumers read them from `msg.options.headers` (e.g. `propagation.extract`). Headers survive
retries, dead-lettering and replays.

### Connection Resilience

The RabbitMQ client includes robust connection management to ensure your application remains operational even when RabbitMQ is unavailable:

```typescript
// Configure connection resilience
const client = new RabbitMQClient({
  url: "amqp://localhost",
  exchange: "main-exchange",
  maxReconnectAttempts: 10, // Maximum reconnection attempts before entering permanent down state
  reconnectBackoffMultiplier: 2, // Multiplier for exponential backoff
  maxReconnectDelay: 30000, // Maximum delay between reconnection attempts (30 seconds)
});

// Get connection status
const status = client.getConnectionStatus();
console.log(`Connected: ${status.connected}`);
console.log(`Permanent failure: ${status.permanentFailure}`);
console.log(`Retry count: ${status.retryCount}`);

// Listen for connection events
client.on("connection_permanently_down", () => {
  console.log("RabbitMQ connection is permanently down");
  // Implement fallback mechanisms or notify monitoring systems
});

// Manually trigger recovery attempt
await client.attemptRecovery();
```

Key features:

- **Exponential Backoff**: Gradually increases delay between reconnection attempts
- **Permanent Down State**: After maximum attempts, enters a permanent down state without crashing
- **Background Recovery**: Periodically attempts recovery in the background
- **Graceful Degradation**: The server keeps running while the broker is down; `publish()` throws `PublishError`, so catch it where losing the message matters
- **Connection Status**: Provides detailed connection status information

### Graceful Shutdown

```typescript
process.on("SIGINT", async () => {
  await client.gracefulShutdown(10000);
  process.exit(0);
});
```

`gracefulShutdown` first cancels all consumers, so no new messages arrive, then waits up to
`timeout` ms for in-flight handlers. Messages that were not acked by then are redelivered by
the broker to another consumer.

## Topic Patterns (RabbitMQ)

RabbitMQ supports topic patterns with wildcards:

- `*` (star) matches exactly one word
- `#` (hash) matches zero or more words

Examples:

- `order.created` - Matches only "order.created" events
- `order.*` - Matches "order.created", "order.updated", etc.
- `order.#` - Matches "order.created", "order.item.added", etc.
- `#` - Matches all messages

## Error Handling

The framework provides custom error classes for different types of errors:

```typescript
import {
  MessagingError,
  ConnectionError,
  PublishError,
  SubscriptionError,
} from "fastify-messaging";

try {
  await fastify.messaging.publish("order.created", { id: "123" });
} catch (error) {
  if (error instanceof PublishError) {
    // Handle publishing error
  } else if (error instanceof ConnectionError) {
    // Handle connection error
  } else {
    // Handle other errors
  }
}
```

## Creating a Custom Provider

You can create your own messaging provider by implementing the `MessagingClient` abstract class:

```typescript
import {
  MessagingClient,
  Message,
  MessageHandler,
  MessageOptions,
  SubscriptionOptions,
} from "fastify-messaging";

export class CustomMessagingClient extends MessagingClient {
  constructor(config: any) {
    super(config);
  }

  async connect(): Promise<void> {
    // Connect to your messaging system
  }

  async publish<T>(
    topic: string,
    message: T,
    options?: MessageOptions
  ): Promise<boolean> {
    // Publish a message
    return true;
  }

  async subscribe<T>(
    topic: string,
    handler: MessageHandler<T>,
    options?: SubscriptionOptions
  ): Promise<string> {
    // Subscribe to messages
    return "subscription-id";
  }

  async unsubscribe(subscriptionId: string): Promise<void> {
    // Unsubscribe from messages
  }

  async close(): Promise<void> {
    // Close the connection
  }
}
```

Then use it with Fastify:

```typescript
const messagingClient = new CustomMessagingClient({
  // Your custom configuration
});

await fastify.register(fastifyMessaging, {
  client: messagingClient,
});
```

## Best Practices

1. **Use TypeScript Interfaces for Events**: Define interfaces for your event types to ensure type safety.

```typescript
interface UserCreatedEvent {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

await fastify.messaging.publish<UserCreatedEvent>("user.created", {
  id: "123",
  name: "John Doe",
  email: "john@example.com",
  createdAt: new Date().toISOString(),
});
```

2. **Use Named Queues for Services**: When you want a service to receive all messages of a certain type, even if it's down temporarily, use a named queue.

```typescript
await fastify.messaging.subscribe<OrderCreatedEvent>(
  "order.created",
  handleOrderCreated,
  {
    queueName: "order-processing-service",
    durable: true,
  }
);
```

3. **Use Correlation IDs**: For request-reply patterns or tracking message flows across services.

```typescript
const correlationId = uuidv4();

await fastify.messaging.publish(
  "user.get",
  { userId: "123" },
  {
    correlationId,
    replyTo: "user-service.replies",
  }
);
```

4. **Handle Errors Properly**: Always wrap messaging operations in try-catch blocks.

```typescript
try {
  await fastify.messaging.publish("order.created", orderData);
} catch (error) {
  fastify.log.error("Failed to publish order.created event", error);
  // Implement fallback strategy or retry logic
}
```

5. **Use DLX for Critical Messages**: Ensure message reliability with dead letter exchanges.

6. **Manual Acknowledgments**: Use ackMode: 'manual' for guaranteed processing.

7. **Priority Queues**: Implement message prioritization for urgent tasks.

```typescript
// Example priority message
await client.publish("order.priority", orderData, {
  priority: 9,
  expiration: 3600000, // 1 hour TTL
});

// Example DLX configuration
await client.subscribeWithDLX(
  "invoice.generate",
  processInvoice,
  "invoice_dlx",
  "invoice_dlx_queue"
);
```

8. **Prefetch Tuning**: Adjust prefetch count based on consumer capacity.

9. **Connection Monitoring**: Use event listeners for connection state management.

10. **Structured Logging**: Utilize setLogLevel for production logging.

## Important Updates and Best Practices

1. **Connection Resilience**: The client now supports robust connection management with automatic recovery and permanent down state detection. Use the `connection_permanently_down` event to implement fallback mechanisms.

2. **Custom Exchanges**: You can now subscribe to different exchanges using the same client instance by specifying `exchangeName` and `exchangeType` in subscription options.

3. **Configurable DLX Routing**: Dead Letter Exchange routing is now fully configurable with `deadLetterRoutingKey` and `deadLetterMessageRoutingKey` options.

4. **TTL for Dead Letter Queues**: Messages in Dead Letter Queues now have a default TTL of 7 days to prevent infinite storage.

5. **Exponential Backoff**: Connection retry logic now uses exponential backoff with configurable parameters.

6. **Manual Acknowledgment**: Always use manual acknowledgment mode for critical messages to ensure proper processing.

7. **Graceful Shutdown**: Implement graceful shutdown to ensure in-flight messages are processed before application exit.

8. **Error Handling**: Implement proper error handling in message handlers to prevent unhandled rejections.

9. **Message Serialization**: Be mindful of message serialization limitations; complex objects may lose information.

10. **Topic Naming**: Use consistent topic naming conventions to make routing patterns predictable.

## Why Use This Package?

- **Abstraction**: Decouples your application code from the specific message broker implementation
- **Future-Proofing**: Switch message brokers without changing your application code
- **Simplicity**: Clean, intuitive API that's easy to use
- **Reliability**: Built-in reconnection and error handling
- **Type Safety**: Full TypeScript support with generics
- **Enterprise-Ready Features**: DLX, priority queues, TTL, and more
- **Production Resilience**: Automatic reconnection, graceful shutdown
- **Enhanced Observability**: Connection events and configurable logging
- **Flexible Patterns**: Support for both topic and fanout exchanges

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

Tests run against a real RabbitMQ broker (default `amqp://localhost`, override with `AMQP_URL`).
They only create uniquely named `test.*` queues and exchanges and delete them afterwards:

```bash
npm test
```

### Releasing

`main` is protected: changes land through pull requests, and the **Test** checks must pass.
To release, in the pull request:

1. `npx changeset` to describe the change (patch/minor/major).
2. `npx changeset version` to bump `package.json` and update `CHANGELOG.md`.
3. Commit both. The **Test** check fails while un-versioned changesets remain.

After merging, **Release to npm** runs the tests, publishes the new version, and creates
its `v<version>` tag and GitHub release.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the MIT License - see the LICENSE file for details.

## Acknowledgments

- [Fastify](https://www.fastify.io/) - The web framework used
- [amqplib](https://github.com/squaremo/amqp.node) - AMQP 0-9-1 library for Node.js
