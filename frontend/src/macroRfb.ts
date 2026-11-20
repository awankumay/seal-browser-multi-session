import RFB from '@novnc/novnc';
import type { MacroSink } from './macro';

/** The parts of noVNC 1.7's RFB that recording and replay need (not in its public API). */
interface RfbInternals {
  sendKey(keysym: number, code: string | null, down?: boolean): void;
  _sendMouse(x: number, y: number, mask: number): void;
  _display: { absX(x: number): number; absY(y: number): number } | null;
  _sock: unknown;
  _rfbConnectionState: string;
  _viewOnly: boolean;
}
const messages = (RFB as unknown as { messages: { pointerEvent(sock: unknown, x: number, y: number, mask: number): void } }).messages;

/**
 * Report every key and mouse event this viewer connection sends, whatever it
 * came from (mouse, trackpad, on-screen keyboard, shortcut buttons). Only
 * this RFB instance is wrapped; returns a function that removes the wrapper.
 */
export function tapRfb(rfb: RFB, rec: MacroSink): () => void {
  const r = rfb as unknown as RfbInternals;
  const proto = Object.getPrototypeOf(r) as RfbInternals;
  r.sendKey = function (keysym, code, down) {
    if (down !== undefined && keysym && r._rfbConnectionState === 'connected') rec.key(keysym, down);
    proto.sendKey.call(this, keysym, code, down);
  };
  r._sendMouse = function (x, y, mask) {
    if (r._display && r._rfbConnectionState === 'connected') rec.pointer(r._display.absX(x), r._display.absY(y), mask & 0x7f);
    proto._sendMouse.call(this, x, y, mask);
  };
  return () => {
    Reflect.deleteProperty(r, 'sendKey');
    Reflect.deleteProperty(r, '_sendMouse');
  };
}

/** Send recorded events straight to this connection (framebuffer coordinates). */
export function rfbSink(rfb: RFB): MacroSink {
  const r = rfb as unknown as RfbInternals;
  return {
    key: (keysym, down) => rfb.sendKey(keysym, null, down),
    pointer: (x, y, mask) => {
      if (r._rfbConnectionState !== 'connected' || r._viewOnly) return;
      messages.pointerEvent(r._sock, x, y, mask);
    },
  };
}
