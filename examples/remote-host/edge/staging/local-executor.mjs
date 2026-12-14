// Test-only machine. Miniflare intercepts the URL and invokes the supervisor locally.
export function containerFor() {
  let stopped, lost;
  const exit = new Promise((resolve) => {
    stopped = resolve;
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
      if (args.length === 1 && args[0] === '/usr/bin/true') {
        if (options.stdin || options.env) throw Error();
        const ready = await globalThis.fetch('https://job.invalid/', { method: 'HEAD' });
        return { exitCode: Promise.resolve(ready.ok ? 0 : 1) };
      }
      if (options.env || args.at(-2) !== '/job/supervise.py') throw Error();
      const response = await globalThis.fetch('https://job.invalid/', {
        method: 'POST',
        body: options.stdin,
      });
      lost = response.headers.get('x-test-destroy') === 'lost';
      return {
        output: async () => ({
          exitCode: response.ok ? 0 : 1,
          stdout: await response.arrayBuffer(),
        }),
      };
    },
    async destroy() {
      this.running = false;
      stopped();
      if (lost) throw Error('destroy-ack-lost');
    },
    inspect: async () => null,
  };
}
