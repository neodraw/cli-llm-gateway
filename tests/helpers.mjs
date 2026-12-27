import { EventEmitter } from "node:events";

export function invokeHandler(handler, { method = "GET", url = "/", body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = headers;
    req.destroy = () => {};

    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.writableEnded = false;
    let rawBody = "";

    res.writeHead = (status, headers = {}) => {
      res.statusCode = status;
      res.headers = headers;
    };
    res.write = (chunk) => {
      rawBody += String(chunk);
    };
    res.end = (chunk = "") => {
      if (chunk) rawBody += String(chunk);
      res.writableEnded = true;
      resolve({ status: res.statusCode, headers: res.headers, text: rawBody, json: () => JSON.parse(rawBody) });
    };

    Promise.resolve(handler(req, res)).catch(reject);

    queueMicrotask(() => {
      if (body !== null) {
        const buf = Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
        req.emit("data", buf);
      }
      req.emit("end");
    });
  });
}
