import { MessagingConfig } from "../../core/types";

export interface RabbitMQConfig extends MessagingConfig {
  url: string;
  exchange: string;
  exchangeType?: "direct" | "topic" | "fanout" | "headers";
  prefetch?: number;
  vhost?: string;
  heartbeat?: number;
  connectionTimeout?: number;
  frameMax?: number;
  maxReconnectAttempts?: number;
  reconnectBackoffMultiplier?: number;
  maxReconnectDelay?: number;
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
  deadLetterRoutingKey?: string;
  /**
   * Retention for every dead-letter queue this client creates, in ms. Expired messages are
   * deleted permanently. Applied only when a DLQ is first created; for existing DLQs set a
   * RabbitMQ policy instead (queue arguments cannot be changed after creation).
   */
  deadLetterTtl?: number;
  /**
   * Queue type for dead-letter queues this client creates. Default "quorum" (replicated, with no
   * delivery limit so peeks and failed replays never drop messages); needs RabbitMQ 4.0+.
   * Use "classic" on RabbitMQ 3.x. Applied only when a DLQ is first created.
   */
  deadLetterQueueType?: "quorum" | "classic";
  /**
   * Extra headers for every publish(), e.g. trace context:
   * `() => { const h = {}; propagation.inject(context.active(), h); return h; }`.
   * Headers passed to publish() win.
   */
  getPublishHeaders?: () => Record<string, string | number | boolean>;
  exchangeOptions?: {
    alternateExchange?: string;
    arguments?: any;
  };
  initialConnectionRetries?: number; // Number of initial connection attempts
  initialConnectionDelay?: number; // Delay between initial connection attempts in ms
}

export type RabbitMQEvents =
  | "connected"
  | "disconnected"
  | "reconnected"
  | "error"
  | "connection_permanently_down"
  /** Every delivery a handler finished: MessageProcessedEvent. */
  | "processed"
  /** A failed message was scheduled for a delayed retry: MessageFailedEvent. */
  | "retried"
  /** A failed message was moved to a dead-letter queue/exchange: MessageFailedEvent. */
  | "dead_lettered";

export interface MessageProcessedEvent {
  queue: string;
  routingKey: string;
  messageId?: string;
  durationMs: number;
  success: boolean;
}

export interface MessageFailedEvent {
  queue: string;
  routingKey: string;
  messageId?: string;
  /** Retries done before this one (retried) or in total (dead_lettered). */
  retryCount: number;
  error: string;
  /** Where the message went: the retry queue, or the dead-letter exchange/queue. */
  destination: string;
}

/** A parked message as returned by peekDeadLetters(). */
export interface DeadLetter {
  content: unknown;
  routingKey: string;
  messageId?: string;
  retryCount: number;
  error?: string;
  failedAt?: string;
  originalQueue?: string;
  headers: Record<string, unknown>;
}
