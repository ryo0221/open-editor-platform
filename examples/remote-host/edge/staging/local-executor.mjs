// Test-only machine. Miniflare intercepts the URL and invokes the supervisor locally.
export function containerFor() {
  let exited, lost;
  const exit = new Promise((resolve, reject) => {
    lost = reject;
    exited = resolve;
  });
  return {
    images: { job: 'local' },
    running: false,
    start(options) {
      if (options.enableInternet !== false) throw Error();
      this.running = true;
    },
    monitor: () => exit,
    setInactivityTimeout: async () => {},
    async exec(args, options) {
      if (options.env || args.at(-1) !== '/job/supervise.py') throw Error();
      const response = await globalThis.fetch('https://job.invalid/', {
        method: 'POST',
        body: options.stdin,
      });
      if (response.headers.get('x-test-monitor') === 'lost') lost(Error('monitor-lost'));
      return {
        output: async () => ({
          exitCode: response.ok ? 0 : 1,
          stdout: await response.arrayBuffer(),
        }),
      };
    },
    async destroy() {
      this.running = false;
      exited();
    },
    inspect: async () => null,
  };
}
