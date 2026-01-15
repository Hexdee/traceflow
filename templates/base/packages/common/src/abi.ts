export type AbiInput = {
  name?: string;
  type: string;
};

export function toSnakeCase(input: string): string {
  const withUnderscore = input
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_");
  return withUnderscore.replace(/^_+|_+$/g, "").toLowerCase();
}

export function sanitizeIdentifier(input: string): string {
  const normalized = input.replace(/[^a-zA-Z0-9_]/g, "_");
  const trimmed = normalized.replace(/^_+|_+$/g, "");
  const fallback = trimmed.length > 0 ? trimmed : "arg";
  return /^[0-9]/.test(fallback) ? `arg_${fallback}` : fallback.toLowerCase();
}

export function makeUnique(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    if (count === 0) {
      return name;
    }
    return `${name}_${count + 1}`;
  });
}

export function eventTableName(contractName: string, eventName: string): string {
  return `event_${toSnakeCase(contractName)}_${toSnakeCase(eventName)}`;
}

export function buildEventColumns(inputs: AbiInput[]): string[] {
  const rawNames = inputs.map((input, index) => {
    const base = input.name && input.name.length > 0 ? input.name : `arg${index}`;
    return sanitizeIdentifier(base);
  });
  return makeUnique(rawNames);
}
