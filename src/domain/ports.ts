/** Text completion the library uses for extraction and profile updates. Supplied by the caller. */
export interface Llm {
  /** Returns the raw model output. The library parses and validates it. */
  complete(request: LlmRequest): Promise<string>;
}

export interface LlmRequest {
  system: string;
  prompt: string;
  maxTokens: number;
}

/** Optional dense embeddings. Vectors are stored per model id, so switching models never mixes spaces. */
export interface Embedder {
  /** Identifies the model and its input format; change it when either changes. */
  readonly model: string;
  readonly dimensions: number;
  embed(texts: readonly string[]): Promise<Float32Array[]>;
}

/** Estimates tokens for budgeting. Pass a real tokenizer count when one is available. */
export type TokenCounter = (text: string) => number;

/**
 * Deliberately pessimistic: English averages about 4 characters per token, but Persian, Arabic,
 * CJK and code are denser, and overestimating only costs a little packing efficiency.
 */
export const approximateTokens: TokenCounter = (text) => Math.ceil(text.length / 3);

export type Clock = () => number;
