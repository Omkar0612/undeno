// Deno.errors, and the translation from Node's error codes.
const names = [
  "NotFound", "PermissionDenied", "ConnectionRefused", "ConnectionReset", "ConnectionAborted", "NotConnected",
  "AddrInUse", "AddrNotAvailable", "BrokenPipe", "AlreadyExists", "InvalidData", "TimedOut", "Interrupted",
  "WriteZero", "WouldBlock", "UnexpectedEof", "BadResource", "Http", "Busy", "NotSupported", "FilesystemLoop",
  "IsADirectory", "NetworkUnreachable", "NotADirectory", "NotCapable",
];
export const errors = Object.fromEntries(names.map((name) => [
  name,
  { [name]: class extends Error {
    constructor(...args) {
      super(...args);
      this.name = name;
    }
  } }[name],
]));

const codes = {
  ENOENT: ["NotFound", "No such file or directory (os error 2)"],
  EACCES: ["PermissionDenied", "Permission denied (os error 13)"],
  EPERM: ["PermissionDenied", "Operation not permitted (os error 1)"],
  EEXIST: ["AlreadyExists", "File exists (os error 17)"],
  EISDIR: ["IsADirectory", "Is a directory (os error 21)"],
  ENOTDIR: ["NotADirectory", "Not a directory (os error 20)"],
  ELOOP: ["FilesystemLoop", "Too many levels of symbolic links (os error 40)"],
  EADDRINUSE: ["AddrInUse", "Address already in use (os error 98)"],
  EADDRNOTAVAIL: ["AddrNotAvailable", "Cannot assign requested address (os error 99)"],
  ECONNREFUSED: ["ConnectionRefused", "Connection refused (os error 111)"],
  ECONNRESET: ["ConnectionReset", "Connection reset by peer (os error 104)"],
  EPIPE: ["BrokenPipe", "Broken pipe (os error 32)"],
  EBADF: ["BadResource", "Bad resource ID"],
  ETXTBSY: ["Busy", "Text file busy (os error 26)"],
};

export function translate(e, operation = e?.syscall ?? null, path = e?.path) {
  if (!codes[e?.code]) return e;
  const [name, text] = codes[e.code];
  const what = operation ? `: ${operation}${path === undefined ? "" : ` '${path}'`}` : "";
  const error = new errors[name](text + what);
  error.code = e.code;
  return error;
}

export class NotInUndeno extends errors.NotSupported {
  constructor(what) {
    super(`${what} does not work in undeno yet. See https://github.com/Omkar0612/undeno/issues`);
  }
}
