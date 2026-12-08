/** Text completion the library uses for extraction and profile updates. Supplied by the caller. */
export interface Llm {
  /** Returns the raw model output. The library parses and validates it. */
  complete(request: LlmRequest): Promise<string>;
}

/** One completion request. */
export interface LlmRequest {
  /** System instructions. */
  system: string;
  /** User message with the data to process. */
  prompt: string;
  /** Upper bound for the reply length. */
  maxTokens: number;
}

/** Optional dense embeddings. Vectors are stored per model id, so switching models never mixes spaces. */
export interface Embedder {
  /** Identifies the model and its input format; change it when either changes. */
  readonly model: string;
  /** Length of every vector the model returns. */
  readonly dimensions: number;
  /** Embeds stored texts (facts, passages) in order; must return one vector per text. */
  embed(texts: readonly string[]): Promise<Float32Array[]>;
  /**
   * Embeds a search query. Optional: many models want a different input format for queries
   * than for documents (for example a "query:" prefix). Falls back to embed().
   */
  embedQuery?(text: string): Promise<Float32Array>;
}

/** Estimates tokens for budgeting. Pass a real tokenizer count when one is available. */
export type TokenCounter = (text: string) => number;

/**
 * Deliberately pessimistic: English averages about 4 characters per token, but Persian, Arabic,
 * CJK and code are denser, and overestimating only costs a little packing efficiency.
 */
export const approximateTokens: TokenCounter = (text: string): number => Math.ceil(text.length / 3);

/** Returns the current time in ms since epoch. */
export type Clock = () => number;
