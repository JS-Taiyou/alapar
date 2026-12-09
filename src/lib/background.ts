/**
 * The slice of an endpoint's context that can keep work alive past its
 * response: the Workers execution context, which the Cloudflare adapter
 * exposes as `locals.cfContext`. A plain-Node runtime has none.
 */
interface BackgroundContext {
  locals: { cfContext?: { waitUntil(promise: Promise<unknown>): void } };
}

/**
 * Let a promise the handler does not await finish after the response is sent.
 *
 * Workers cancels whatever is still pending when the response leaves the
 * handler, so a promise that is merely fired (`void something()`) dies with
 * the request — unless it is handed to `waitUntil` first. Every background
 * write (the version mirror, push notifications) goes through here.
 */
export function afterResponse(ctx: BackgroundContext, work: Promise<unknown>): void {
  ctx.locals?.cfContext?.waitUntil(work);
}
