export const name = 'oep-jobs-v1';
export const send = (ns, key, data) =>
  ns.get(ns.idFromName(key)).fetch('https://internal.invalid/', {
    method: 'POST',
    body: JSON.stringify(data),
  });
export const toSlots = (ns, data) => send(ns, name, data);
