// A terminal answers questions from the program running in it (where the cursor
// is, what colour the background is, where the mouse was clicked). xterm hands
// those answers over the same way as typing, but they belong only to the pane
// that was asked, so they must never be copied to other panes.

/* eslint-disable no-control-regex */
const REPLIES = [
  /^\x1b\[\??\d+;\d+(;\d+)?R$/, // cursor position
  /^\x1b\[[?>=]?[\d;]*c$/, // device attributes
  /^\x1b\[\??[\d;]*n$/, // device status
  /^\x1b\[\d+(;\d+)*t$/, // window and cell size
  /^\x1b\[\??[\d;]*\$y$/, // mode report
  /^\x1b\[[IO]$/, // focus gained and lost
  /^\x1b\[<\d+;\d+;\d+[Mm]$/, // mouse (SGR)
  /^\x1b\[M[\s\S]{3}$/, // mouse (X10)
  /^\x1b\[\d+;\d+;\d+M$/, // mouse (urxvt)
  /^\x1b\][\s\S]*(\x07|\x1b\\)$/, // OSC, such as a colour query
  /^\x1bP[\s\S]*\x1b\\$/, // DCS
];

/** F3 with Shift, Ctrl or Alt looks like a cursor report, but it is a key. */
const MODIFIED_F3 = /^\x1b\[1;[2-8]R$/;

export function isTerminalReply(data: string): boolean {
  return !MODIFIED_F3.test(data) && REPLIES.some((reply) => reply.test(data));
}
