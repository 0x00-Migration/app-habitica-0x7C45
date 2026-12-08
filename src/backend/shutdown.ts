// Clean shutdown on SIGTERM / SIGINT. The runtime sends SIGTERM when the app's last window closes and, in sessions
// where a backend lives per window, on every page reload; it sends SIGKILL 3 s later. So: stop accepting connections,
// let the requests in flight finish (bounded), then close MongoDB and exit 0, all well inside those 3 s.

// What can be closed: an http.Server (the setup page's or Habitica's).
export interface ClosableServer {
  close(callback?: (error?: Error) => void): unknown;
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
}

// Stops accepting connections and waits for the open ones to end. Idle keep-alive connections are closed at once;
// connections still busy after graceMs are cut. Resolves to whether everything ended on its own.
export function closeServer(server: ClosableServer, graceMs: number): Promise<'drained' | 'cut'> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A keep-alive connection whose request finishes after close() stays open, idle, and holds the close: close
    // the idle ones again until everything has ended.
    const sweep = setInterval(() => server.closeIdleConnections?.(), 25);
    server.close(() => {
      clearInterval(sweep);
      if (timer) clearTimeout(timer);
      resolve('drained');
    });
    server.closeIdleConnections?.();
    timer = setTimeout(() => {
      clearInterval(sweep);
      server.closeAllConnections?.();
      resolve('cut');
    }, graceMs);
  });
}

// Errors MongoDB operations end with when the client is closed under them. During shutdown they are expected (a
// fire-and-forget query upstream started at load time, say), not a bug: they are logged as such, not as unhandled.
export function isClosedClientError(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const { name, message } = reason as { name?: unknown; message?: unknown };
  if (name === 'MongoClientClosedError' || name === 'MongoTopologyClosedError') return true;
  return typeof message === 'string'
    && /client was closed|session that has ended|Topology is closed/i.test(message);
}

export interface ShutdownOptions {
  // Stops what currently serves (the setup page, or Habitica and its MongoDB connection).
  stop: () => Promise<void>;
  // Hard limit for stop(): exit anyway after it, before the runtime's SIGKILL.
  limitMs: number;
  log?: (line: string) => void;
  exit?: (code: number) => void;
}

// Runs the shutdown once, however many signals arrive. Exit code 0 also when stop() fails or takes too long: there is
// nothing to restart, and the runtime counts a non-zero exit as a crash.
export function makeShutdown(options: ShutdownOptions): { (signal: string): Promise<void>; readonly started: boolean } {
  const log = options.log ?? (line => console.log(line));
  const exit = options.exit ?? (code => process.exit(code));
  let started = false;
  const run = async (signal: string) => {
    if (started) return;
    started = true;
    log(`[habitica] ${signal}: shutting down`);
    const limit = new Promise<'limit'>(resolve => {
      const timer = setTimeout(() => resolve('limit'), options.limitMs);
      (timer as { unref?: () => void }).unref?.();
    });
    try {
      const result = await Promise.race([options.stop().then(() => 'done' as const), limit]);
      log(result === 'done' ? '[habitica] shut down cleanly' : `[habitica] shutdown still busy after ${options.limitMs} ms; exiting`);
    } catch (error) {
      log(`[habitica] shutdown: ${error instanceof Error ? error.message : String(error)}; exiting`);
    }
    exit(0);
  };
  return Object.defineProperty(run, 'started', { get: () => started }) as typeof run & { readonly started: boolean };
}
