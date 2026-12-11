import Anthropic from '@anthropic-ai/sdk';
import { isLoopbackUrl } from './policy';

export type ProviderKind = 'anthropic' | 'openai' | 'local';

export interface ProviderConfig {
    kind: ProviderKind;
    model: string;
    /** OpenAI-compatible and local servers. */
    baseUrl?: string;
    apiKey?: string;
}

export interface Turn {
    role: 'user' | 'assistant';
    content: string;
}

export interface CompleteRequest {
    system: string;
    messages: Turn[];
    maxTokens: number;
    /** low for short answers (writing a command), medium for explanations. */
    effort: 'low' | 'medium' | 'high';
    signal?: AbortSignal;
}

export interface CompleteResult {
    text: string;
    model: string;
    inputTokens?: number;
    outputTokens?: number;
}

export class ProviderError extends Error {}

export const DEFAULT_MODELS: Record<ProviderKind, string> = {
    anthropic: 'claude-opus-5-5',
    openai: 'gpt-5',
    local: 'llama3.1',
};

export const ANTHROPIC_URL = 'https://api.anthropic.com';

/** The URL a provider's requests go to, for the local-only check and the audit log. */
export function providerUrl(cfg: ProviderConfig): string {
    if (cfg.kind === 'anthropic') return ANTHROPIC_URL;
    return (cfg.baseUrl || '').replace(/\/+$/, '');
}

export function isLocalProvider(cfg: ProviderConfig): boolean {
    return cfg.kind !== 'anthropic' && isLoopbackUrl(providerUrl(cfg));
}

/** fetch that refuses redirects, so a "local" URL can't bounce a request to the internet. */
const noRedirectFetch = (input: string | URL | Request, init?: RequestInit) => fetch(input, { ...init, redirect: 'error' });

async function anthropic(cfg: ProviderConfig, req: CompleteRequest): Promise<CompleteResult> {
    if (!cfg.apiKey) throw new ProviderError('No Anthropic API key is saved.');
    const client = new Anthropic({ apiKey: cfg.apiKey, fetch: noRedirectFetch, maxRetries: 2, timeout: 120_000 });
    const model = cfg.model || DEFAULT_MODELS.anthropic;
    // Refusal fallback lets a declined request continue on another model inside the same call
    const useFallback = /^claude-(opus-5-5|opus-5|fable-5|sonnet-5-5)/.test(model);
    try {
        const params: any = {
            model,
            max_tokens: req.maxTokens,
            system: req.system,
            messages: req.messages,
            output_config: { effort: req.effort },
        };
        if (useFallback) {
            params.betas = ['server-side-fallback-2026-07-01'];
            params.fallbacks = 'default';
        }
        const res: any = useFallback
            ? await client.beta.messages.create(params, { signal: req.signal })
            : await client.messages.create(params, { signal: req.signal });
        if (res.stop_reason === 'refusal') throw new ProviderError('The model declined this request.');
        const text = (res.content as { type: string; text?: string }[])
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('');
        return { text, model: res.model, inputTokens: res.usage?.input_tokens, outputTokens: res.usage?.output_tokens };
    } catch (e: any) {
        if (e instanceof ProviderError) throw e;
        if (e instanceof Anthropic.AuthenticationError) throw new ProviderError('The Anthropic API key was rejected.');
        if (e instanceof Anthropic.PermissionDeniedError) throw new ProviderError('This API key cannot use that model.');
        if (e instanceof Anthropic.NotFoundError) throw new ProviderError(`Model ${model} was not found.`);
        if (e instanceof Anthropic.RateLimitError) throw new ProviderError('Rate limited by Anthropic. Try again in a moment.');
        if (e instanceof Anthropic.BadRequestError) throw new ProviderError(`Anthropic refused the request: ${e.message}`);
        if (e instanceof Anthropic.APIConnectionError) throw new ProviderError('Could not reach api.anthropic.com.');
        if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic error ${e.status ?? ''}: ${e.message}`);
        if (e?.name === 'AbortError') throw new ProviderError('Cancelled');
        throw new ProviderError(e?.message || String(e));
    }
}

/** OpenAI, OpenRouter, Gemini's OpenAI endpoint, Ollama, LM Studio, vLLM... */
async function openaiCompatible(cfg: ProviderConfig, req: CompleteRequest): Promise<CompleteResult> {
    const base = providerUrl(cfg);
    if (!base) throw new ProviderError('No server URL is set.');
    const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    let res: Response;
    try {
        res = await noRedirectFetch(url, {
            method: 'POST',
            headers,
            signal: req.signal,
            body: JSON.stringify({
                model: cfg.model || DEFAULT_MODELS[cfg.kind],
                max_tokens: req.maxTokens,
                messages: [{ role: 'system', content: req.system }, ...req.messages],
            }),
        });
    } catch (e: any) {
        if (e?.name === 'AbortError') throw new ProviderError('Cancelled');
        throw new ProviderError(`Could not reach ${new URL(url).host}${/redirect/i.test(String(e?.cause?.message || e?.message)) ? ' (it tried to redirect, which is not allowed)' : ''}.`);
    }
    const body: any = await res.json().catch(() => null); // not JSON: the status text below explains it
    if (!res.ok) {
        const msg = body?.error?.message || body?.message || res.statusText;
        if (res.status === 401 || res.status === 403) throw new ProviderError(`The server rejected the API key (${res.status}).`);
        throw new ProviderError(`The server answered ${res.status}: ${msg}`);
    }
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new ProviderError('The server sent an answer ShellLeap could not read.');
    return { text, model: body?.model || cfg.model, inputTokens: body?.usage?.prompt_tokens, outputTokens: body?.usage?.completion_tokens };
}

export function complete(cfg: ProviderConfig, req: CompleteRequest): Promise<CompleteResult> {
    return cfg.kind === 'anthropic' ? anthropic(cfg, req) : openaiCompatible(cfg, req);
}
