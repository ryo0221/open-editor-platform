export class Failure extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}
export const check = (ok, code, status) => {
  if (!ok) throw new Failure(code, status);
};
