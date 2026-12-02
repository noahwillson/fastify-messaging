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
  | "connection_permanently_down";
