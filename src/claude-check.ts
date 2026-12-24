// Looks at a request to Claude while it is passed on, for an agent that is kept to a list of sites (HA-23).
// It stops where the request asks for something that would leave data with a stranger, and what Claude has
// of it by then is not a whole request. The request is not changed and is nowhere in one piece, because an
// agent can make it as long as it likes and of anything.
import { Transform } from 'node:stream';
import { HttpError } from './http.ts';

// These make the servers of Claude go to an address that the request names. They have a name for all of
// it, `organization_url_fetch_disabled`: https://platform.claude.com/docs/en/api/beta/messages/create
const GOES_OUT = /^(?:url$|web_fetch|mcp_toolset)/;
// What a tool is given and what that looks like: nothing in it means anything to the servers.
const OF_A_TOOL = new Set(['input', 'input_schema', 'input_examples', 'schema']);
// None of the names here is longer, also with every letter written as \u0000.
const LONGEST_NAME = 200;

const refused = (what: string) => new HttpError(403, `This agent is kept to a list of sites. So the hub does not pass on what sends Claude to an address (a picture or a document by its URL, the tool web_fetch, mcp_servers), nor a thread, in which that could be from before. This request has ${what}.`);
const noJson = () => new HttpError(400, 'The request is not valid JSON.');

export function checkRequest(): Transform {
  // Another way to write the letters could hide something from the hub that Claude reads.
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let depth = 0;
  // The text between quotes that is being read, as it is written, and the last one.
  let text: string | undefined;
  let isEscaped = false;
  let name: string | undefined;
  // A word without quotes: true, false, null or a number.
  let word = '';
  // Whether what comes is a value: it stands behind a colon.
  let isValue = false;
  // How deep the object lies whose present member is of a tool.
  let tool: number | undefined;

  const endOfText = () => {
    const said: string | undefined = text!.length > LONGEST_NAME ? undefined : text!.includes('\\') ? JSON.parse(`"${text}"`) : text;
    text = undefined;
    if (!isValue) { name = said; return; }
    isValue = false;
    if (tool === undefined && name === 'type' && said && GOES_OUT.test(said)) throw refused(`the type ${said.slice(0, 40)}`);
  };
  const endOfWord = () => {
    if (!/^(?:true|false|null|-?\d[\d.eE+-]*)$/.test(word)) throw noJson();
    word = '';
    isValue = false;
  };
  // What stands between the texts and the words.
  const sign = (c: string) => {
    if (c === ':') {
      isValue = true;
      if (tool !== undefined) return;
      if (name !== undefined && OF_A_TOOL.has(name)) tool = depth;
      if (name === 'mcp_servers' || (name === 'thread' && depth === 1)) throw refused(name);
      return;
    }
    isValue = false;
    if (c === '{' || c === '[') depth++;
    else {
      if (tool === depth) tool = undefined;
      if (c !== ',') depth--;
    }
  };
  const read = (part: string) => {
    for (let i = 0; i < part.length; i++) {
      const c = part[i];
      if (text !== undefined) {
        if (c < ' ') throw noJson();
        if (c === '"' && !isEscaped) { endOfText(); continue; }
        isEscaped = c === '\\' && !isEscaped;
        if (text.length <= LONGEST_NAME) text += c;
        continue;
      }
      const isSign = c === '{' || c === '}' || c === '[' || c === ']' || c === ',' || c === ':';
      if (isSign || c === '"' || c === ' ' || c === '\n' || c === '\r' || c === '\t') {
        if (word) endOfWord();
        if (isSign) sign(c);
        else if (c === '"') text = '';
      } else if (word.length < LONGEST_NAME) word += c;
      else throw noJson();
    }
  };

  return new Transform({
    transform(chunk, _, done) {
      try {
        read(decoder.decode(chunk, { stream: true }));
        done(null, chunk);
      } catch (e) {
        done(e instanceof HttpError ? e : noJson());
      }
    },
  });
}
