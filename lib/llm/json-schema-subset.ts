type Schema = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function resolvePointer(root: Schema, reference: string): Schema {
  if (!reference.startsWith("#/")) throw new Error(`Only local JSON Schema references are supported: ${reference}`);
  let current: unknown = root;
  for (const encoded of reference.slice(2).split("/")) {
    const part = encoded.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(current) || !(part in current)) throw new Error(`Unresolved JSON Schema reference: ${reference}`);
    current = current[part];
  }
  if (!isObject(current)) throw new Error(`JSON Schema reference is not an object: ${reference}`);
  return current;
}

function matchesType(value: unknown, type: string): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isObject(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

export function validateJsonSchemaSubset(value: unknown, schemaInput: Schema): string[] {
  const errors: string[] = [];
  function visit(current: unknown, unresolved: Schema, path: string): void {
    const schema = typeof unresolved.$ref === "string" ? resolvePointer(schemaInput, unresolved.$ref) : unresolved;
    if ("const" in schema && !deepEqual(current, schema.const)) errors.push(`CONST:${path}`);
    if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => deepEqual(current, candidate))) errors.push(`ENUM:${path}`);
    const types = Array.isArray(schema.type) ? schema.type.map(String) : typeof schema.type === "string" ? [schema.type] : [];
    if (types.length > 0 && !types.some((type) => matchesType(current, type))) {
      errors.push(`TYPE:${path}`);
      return;
    }
    if (typeof current === "string") {
      if (typeof schema.minLength === "number" && current.length < schema.minLength) errors.push(`MIN_LENGTH:${path}`);
      if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(current)) errors.push(`PATTERN:${path}`);
    }
    if (Array.isArray(current)) {
      if (typeof schema.minItems === "number" && current.length < schema.minItems) errors.push(`MIN_ITEMS:${path}`);
      if (schema.uniqueItems === true && new Set(current.map((item) => JSON.stringify(item))).size !== current.length) errors.push(`UNIQUE_ITEMS:${path}`);
      if (isObject(schema.items)) current.forEach((item, index) => visit(item, schema.items as Schema, `${path}[${index}]`));
    }
    if (isObject(current)) {
      const properties = isObject(schema.properties) ? schema.properties : {};
      const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
      for (const name of required) if (!(name in current)) errors.push(`REQUIRED:${path}.${name}`);
      if (schema.additionalProperties === false) {
        for (const name of Object.keys(current)) if (!(name in properties)) errors.push(`ADDITIONAL_PROPERTY:${path}.${name}`);
      }
      for (const [name, childSchema] of Object.entries(properties)) {
        if (name in current && isObject(childSchema)) visit(current[name], childSchema, `${path}.${name}`);
      }
    }
  }
  visit(value, schemaInput, "$");
  return [...new Set(errors)];
}

export function dereferenceJsonSchema(schemaInput: Schema): Schema {
  function expand(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(expand);
    if (!isObject(value)) return value;
    if (typeof value.$ref === "string") return expand(resolvePointer(schemaInput, value.$ref));
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !["$schema", "$id", "$defs", "title"].includes(key))
      .map(([key, child]) => [key, expand(child)]));
  }
  return expand(schemaInput) as Schema;
}
