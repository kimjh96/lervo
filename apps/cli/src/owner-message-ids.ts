// The number the app gives a message of the owner's, and the record that message makes: the same
// 24 hex digits under `msg_` and `pli_`.

const MESSAGE = /^msg_([a-f0-9]{24})$/u;

export const isMessage = (id: string): boolean => MESSAGE.test(id);
export const itemOfMessage = (id: string): string => `pli_${MESSAGE.exec(id)![1]!}`;
export const messageOfItem = (id: string): string => id.replace(/^pli_/u, "msg_");
