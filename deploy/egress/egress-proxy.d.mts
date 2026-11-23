import type { Server } from 'node:http';

export type Cidr = [string, number];
export interface EgressLogEntry {
  action: 'deny';
  host: string;
  reason: 'port' | 'domain' | 'dns' | 'address';
}
export function parseCidrs(list: string | undefined): Cidr[];
export function isBlockedAddress(ip: string, allowPrivate?: Cidr[]): boolean;
export function parseAllow(list: string | undefined): string[];
export function isAllowedHost(host: string, allow: string[]): boolean;
export function createEgressProxy(opts: {
  allow: string[];
  ports?: number[];
  allowPrivate?: Cidr[];
  lookup?: (host: string) => Promise<string[]>;
  log?: (entry: EgressLogEntry) => void;
}): Server;
