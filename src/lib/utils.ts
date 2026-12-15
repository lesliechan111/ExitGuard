import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function buildTerminalProxyCmd(mixedPort: number): string {
  return `export https_proxy=http://127.0.0.1:${mixedPort} http_proxy=http://127.0.0.1:${mixedPort} all_proxy=socks5://127.0.0.1:${mixedPort}`;
}
