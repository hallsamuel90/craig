import { StringDecoder } from "node:string_decoder";

/** terminal-kit's key parser requires each read to end at a UTF-8 boundary. */
// eslint-disable-next-line no-unused-vars
export function withUtf8InputBoundaries(receive: (chunk: Buffer) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  return (chunk) => {
    const complete = decoder.write(chunk);
    if (complete) receive(Buffer.from(complete, "utf8"));
  };
}
