import { makeUnique, sanitizeIdentifier, toSnakeCase } from "./format.js";

export type AbiEventInput = {
  name?: string;
  type: string;
  indexed?: boolean;
};

export type AbiEvent = {
  type: "event";
  name: string;
  inputs: AbiEventInput[];
};

export type ParsedAbi = {
  events: AbiEvent[];
};

export function parseAbi(rawAbi: unknown): ParsedAbi {
  const items = Array.isArray(rawAbi) ? rawAbi : (rawAbi as { abi?: unknown }).abi;
  if (!Array.isArray(items)) {
    throw new Error("ABI must be a JSON array or an object with an abi field");
  }

  const events = items.filter((item) => item && item.type === "event") as AbiEvent[];
  return { events };
}

export function eventTableName(contractName: string, eventName: string): string {
  const contract = toSnakeCase(contractName);
  const event = toSnakeCase(eventName);
  return `event_${contract}_${event}`;
}

export function buildEventColumns(inputs: AbiEventInput[]): string[] {
  const rawNames = inputs.map((input, index) => {
    const base = input.name && input.name.length > 0 ? input.name : `arg${index}`;
    return sanitizeIdentifier(base);
  });
  return makeUnique(rawNames);
}

export function solidityTypeToSql(solidityType: string): string {
  if (solidityType.endsWith("[]") || solidityType.includes("[")) {
    return "jsonb";
  }
  if (solidityType.startsWith("uint") || solidityType.startsWith("int")) {
    return "numeric";
  }
  if (solidityType === "address") {
    return "text";
  }
  if (solidityType === "bool") {
    return "boolean";
  }
  if (solidityType === "string") {
    return "text";
  }
  if (solidityType.startsWith("bytes")) {
    return "text";
  }
  if (solidityType === "tuple") {
    return "jsonb";
  }
  return "text";
}

export function solidityTypeToTs(solidityType: string): string {
  if (solidityType.endsWith("[]") || solidityType.includes("[")) {
    return "unknown[]";
  }
  if (solidityType.startsWith("uint") || solidityType.startsWith("int")) {
    return "string";
  }
  if (solidityType === "address") {
    return "string";
  }
  if (solidityType === "bool") {
    return "boolean";
  }
  if (solidityType === "string") {
    return "string";
  }
  if (solidityType.startsWith("bytes")) {
    return "string";
  }
  if (solidityType === "tuple") {
    return "Record<string, unknown>";
  }
  return "unknown";
}
