// Test-only machine. Miniflare intercepts the URL and invokes the supervisor locally.
export function containerFor() {
  let killed, lost;
  const exit = new Promise((_, reject) => {
    killed = reject;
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
      killed(Object.assign(Error('killed'), { exitCode: 137 }));
      if (lost) throw Error('destroy-ack-lost');
    },
    inspect: async () => null,
  };
}
