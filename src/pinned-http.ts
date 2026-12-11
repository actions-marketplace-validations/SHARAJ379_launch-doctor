import { type IncomingMessage, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { ResolvedAddress } from './net-guard.js';

/**
 * One GET for the live scan, connecting only to addresses that were already checked.
 *
 * `fetch` resolves a host name again when it connects, so a DNS server could answer the check with a public address
 * and the connection with a private one (DNS rebinding). Here the request is made with node:http or node:https and a
 * `lookup` that never asks DNS: it hands back the checked addresses and nothing else. The URL's host name is still
 * used for the Host header, and for TLS (the server name and the certificate check), so HTTPS works as before.
 */

export interface PinnedRequest {
  url: URL;
  /** The checked addresses for `url`'s host. The connection goes to one of these, never anywhere else. */
  addresses: ResolvedAddress[];
  headers: Record<string, string>;
  /** For the whole request, body included. */
  timeoutMs: number;
  /** Stop reading the (decompressed) body after this many bytes. */
  maxBytes: number;
  /** Don't read the body of a redirect that will be followed. */
  skipRedirectBody: boolean;
}

export interface RawReply {
  status: number;
  headers: Headers;
  body: string;
}

/** A `lookup` for one request that only ever returns `addresses`. */
export function pinnedLookup(addresses: ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const family = options?.family === 4 || options?.family === 6 ? options.family : undefined;
    const list = family ? addresses.filter((a) => a.family === family) : addresses;
    if (!list.length) {
      const err: NodeJS.ErrnoException = new Error('No checked address for this request');
      err.code = 'ENOTFOUND';
      callback(err, '', 0);
      return;
    }
    if (options?.all) callback(null, list);
    else callback(null, list[0]!.address, list[0]!.family);
  };
}

function toHeaders(res: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      try {
        headers.append(name, v);
      } catch {
        // a value the Headers class refuses is left out
      }
    }
  }
  return headers;
}

function decoded(res: IncomingMessage): Readable {
  const encoding = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
  if (encoding === 'gzip' || encoding === 'x-gzip') return res.pipe(createGunzip());
  if (encoding === 'deflate') return res.pipe(createInflate());
  if (encoding === 'br') return res.pipe(createBrotliDecompress());
  return res;
}

/** Rejects when the site can't be reached, times out or sends a broken body. */
export function pinnedGet(req: PinnedRequest): Promise<RawReply> {
  const { url } = req;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, reply?: RawReply) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(reply!);
    };

    const request = send(
      {
        protocol: url.protocol,
        host,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { ...req.headers, 'accept-encoding': 'gzip, deflate, br' },
        lookup: pinnedLookup(req.addresses),
        // No shared agent: a pooled connection could have been made to another address for the same name.
        agent: false,
        // TLS checks the certificate against the host name, never the address. An IP address has no server name.
        servername: isIP(host) ? undefined : host,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = toHeaders(res);
        if (req.skipRedirectBody && status >= 300 && status < 400 && res.headers.location) {
          res.destroy();
          finish(null, { status, headers, body: '' });
          return;
        }
        const body = decoded(res);
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () => finish(null, { status, headers, body: Buffer.concat(chunks).toString('utf8') });
        body.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= req.maxBytes) {
            done();
            res.destroy();
            body.destroy();
          }
        });
        body.on('end', done);
        body.on('error', (err) => finish(err));
        res.on('error', (err) => finish(err));
      },
    );
    const timer = setTimeout(() => request.destroy(new Error('The request timed out')), req.timeoutMs);
    request.on('error', (err) => finish(err));
    request.end();
  });
}
