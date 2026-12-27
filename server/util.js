import crypto from 'node:crypto';
export const id = () => crypto.randomUUID();
export const now = () => (globalThis.__now ? globalThis.__now() : new Date().toISOString());
export class HttpError extends Error { constructor(m, s = 400, extra) { super(m); this.status = s; Object.assign(this, extra); } }
export const fail = (m, s, extra) => { throw new HttpError(m, s, extra); };
