/** A problem the user can act on. `key` is a message in the i18n files. */
export class UserError extends Error {
  constructor(key, vars = {}) {
    super(key);
    this.name = 'UserError';
    this.key = key;
    this.vars = vars;
  }
}
