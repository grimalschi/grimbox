// JSON Schema checks, shared by the rules on tools (R-2) and the inputs of operations (AD-1).
import { Ajv } from 'ajv';

const ajv = new Ajv({ allErrors: true, strict: false });

export type Validator = ReturnType<Ajv['compile']>;

// Compiled schemas by their text: a schema is compiled once, not at every use.
const compiled = new Map<string, Validator>();

// Throws when the schema itself is not valid.
export function validatorOf(schema: unknown): Validator {
  const text = JSON.stringify(schema);
  let validate = compiled.get(text);
  if (!validate) {
    validate = ajv.compile(JSON.parse(text));
    compiled.set(text, validate);
  }
  return validate;
}

// What is wrong with a value, in plain words.
export function describeErrors(errors: any[] | null | undefined, whole = 'the arguments'): string {
  return (errors ?? []).map((e) => {
    const where = e.instancePath ? `'${e.instancePath.slice(1).replace(/\//g, '.')}'` : whole;
    if (e.keyword === 'required') return `'${e.params.missingProperty}' is required`;
    if (e.keyword === 'additionalProperties') return `'${e.params.additionalProperty}' is not allowed`;
    if (e.keyword === 'enum') return `${where} ${e.message}: ${e.params.allowedValues.map((v: unknown) => JSON.stringify(v)).join(', ')}`;
    if (e.keyword === 'const') return `${where} ${e.message} ${JSON.stringify(e.params.allowedValue)}`;
    return `${where} ${e.message}`;
  }).join('; ');
}
