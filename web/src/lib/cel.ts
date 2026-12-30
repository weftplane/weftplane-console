// Browser-side CEL syntax checker (parse only). It never evaluates a CEL
// expression; Gate remains the compiler and evaluator of record.

const MAX_EXPRESSION_BYTES = 4096;

type TokenKind = "ident" | "number" | "string" | "op" | "eof";

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

const MULTI_OPS = ["||", "&&", "==", "!=", "<=", ">="];
const SINGLE = new Set(["!", "<", ">", "+", "-", "*", "/", "%", "?", ":", ".", ",", "(", ")", "[", "]", "{", "}"]);

class CelSyntaxError extends Error {
  constructor(
    message: string,
    public pos: number,
  ) {
    super(message);
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) throw new CelSyntaxError("unterminated block comment", i);
      i = end + 2;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (MULTI_OPS.includes(two)) {
      tokens.push({ kind: "op", value: two, pos: i });
      i += 2;
      continue;
    }
    if (SINGLE.has(ch)) {
      tokens.push({ kind: "op", value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      const triple = source.slice(i, i + 3) === quote.repeat(3);
      i += triple ? 3 : 1;
      let closed = false;
      while (i < source.length) {
        if (triple && source.slice(i, i + 3) === quote.repeat(3)) {
          i += 3;
          closed = true;
          break;
        }
        if (!triple && source[i] === quote) {
          i += 1;
          closed = true;
          break;
        }
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (!triple && source[i] === "\n") {
          throw new CelSyntaxError("newline in string literal", i);
        }
        i += 1;
      }
      if (!closed) throw new CelSyntaxError("unterminated string literal", start);
      tokens.push({ kind: "string", value: source.slice(start, i), pos: start });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      if (ch === "0" && /[xX]/.test(source[i + 1] ?? "")) {
        i += 2;
        while (i < source.length && /[0-9a-fA-F]/.test(source[i])) i += 1;
      } else {
        while (i < source.length && /[0-9]/.test(source[i])) i += 1;
        if (source[i] === "." && /[0-9]/.test(source[i + 1] ?? "")) {
          i += 1;
          while (i < source.length && /[0-9]/.test(source[i])) i += 1;
        }
        if (/[eE]/.test(source[i] ?? "")) {
          i += 1;
          if (/[+-]/.test(source[i] ?? "")) i += 1;
          if (!/[0-9]/.test(source[i] ?? "")) throw new CelSyntaxError("malformed numeric exponent", i);
          while (i < source.length && /[0-9]/.test(source[i])) i += 1;
        }
      }
      if (/[uU]/.test(source[i] ?? "")) i += 1;
      tokens.push({ kind: "number", value: source.slice(start, i), pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i += 1;
      tokens.push({ kind: "ident", value: source.slice(start, i), pos: start });
      continue;
    }
    throw new CelSyntaxError(`unexpected character "${ch}"`, i);
  }
  tokens.push({ kind: "eof", value: "", pos: source.length });
  return tokens;
}

class CelParser {
  private index = 0;

  constructor(private tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.index];
  }

  private next(): Token {
    const token = this.tokens[this.index];
    this.index += 1;
    return token;
  }

  private matchOp(value: string): boolean {
    const token = this.peek();
    if (token.kind === "op" && token.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private matchKeyword(value: string): boolean {
    const token = this.peek();
    if (token.kind === "ident" && token.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private expectOp(value: string): void {
    const token = this.peek();
    if (token.kind === "op" && token.value === value) {
      this.index += 1;
      return;
    }
    throw new CelSyntaxError(`expected "${value}" but found ${this.describe(token)}`, token.pos);
  }

  private expectIdent(): Token {
    const token = this.peek();
    if (token.kind !== "ident") {
      throw new CelSyntaxError(`expected identifier but found ${this.describe(token)}`, token.pos);
    }
    this.index += 1;
    return token;
  }

  private describe(token: Token): string {
    if (token.kind === "eof") return "end of expression";
    return `"${token.value}"`;
  }

  parse(): void {
    if (this.peek().kind === "eof") throw new CelSyntaxError("expression is empty", this.peek().pos);
    this.conditional();
    const trailing = this.peek();
    if (trailing.kind !== "eof") {
      throw new CelSyntaxError(`unexpected token ${this.describe(trailing)}`, trailing.pos);
    }
  }

  private conditional(): void {
    this.or();
    if (this.matchOp("?")) {
      this.conditional();
      this.expectOp(":");
      this.conditional();
    }
  }

  private or(): void {
    this.and();
    while (this.matchOp("||")) this.and();
  }

  private and(): void {
    this.relational();
    while (this.matchOp("&&")) this.relational();
  }

  private relational(): void {
    this.additive();
    for (;;) {
      if (
        this.matchOp("==") ||
        this.matchOp("!=") ||
        this.matchOp("<=") ||
        this.matchOp(">=") ||
        this.matchOp("<") ||
        this.matchOp(">")
      ) {
        this.additive();
        continue;
      }
      if (this.matchKeyword("in")) {
        this.additive();
        continue;
      }
      break;
    }
  }

  private additive(): void {
    this.multiplicative();
    while (this.matchOp("+") || this.matchOp("-")) this.multiplicative();
  }

  private multiplicative(): void {
    this.unary();
    while (this.matchOp("*") || this.matchOp("/") || this.matchOp("%")) this.unary();
  }

  private unary(): void {
    if (this.matchOp("!") || this.matchOp("-")) {
      this.unary();
      return;
    }
    this.postfix();
  }

  private postfix(): void {
    this.primary();
    for (;;) {
      if (this.matchOp(".")) {
        this.expectIdent();
        continue;
      }
      if (this.matchOp("(")) {
        this.arguments();
        continue;
      }
      if (this.matchOp("[")) {
        this.conditional();
        this.expectOp("]");
        continue;
      }
      break;
    }
  }

  private arguments(): void {
    if (this.matchOp(")")) return;
    this.conditional();
    while (this.matchOp(",")) this.conditional();
    this.expectOp(")");
  }

  private primary(): void {
    const token = this.peek();
    if (token.kind === "number" || token.kind === "string") {
      this.next();
      return;
    }
    if (token.kind === "ident") {
      if (token.value === "in") throw new CelSyntaxError('unexpected "in"', token.pos);
      this.next();
      return;
    }
    if (this.matchOp("(")) {
      this.conditional();
      this.expectOp(")");
      return;
    }
    if (this.matchOp("[")) {
      if (!this.matchOp("]")) {
        this.conditional();
        while (this.matchOp(",")) this.conditional();
        this.expectOp("]");
      }
      return;
    }
    if (this.matchOp("{")) {
      if (!this.matchOp("}")) {
        this.mapEntry();
        while (this.matchOp(",")) this.mapEntry();
        this.expectOp("}");
      }
      return;
    }
    throw new CelSyntaxError(`unexpected token ${this.describe(token)}`, token.pos);
  }

  private mapEntry(): void {
    const key = this.peek();
    if (key.kind === "ident" || key.kind === "string" || key.kind === "number") {
      this.next();
    } else if (this.matchOp("(")) {
      this.conditional();
      this.expectOp(")");
    } else {
      throw new CelSyntaxError(`expected map key but found ${this.describe(key)}`, key.pos);
    }
    this.expectOp(":");
    this.conditional();
  }
}

export interface CelValidation {
  ok: boolean;
  error: string | null;
}

export function validateCel(source: string): CelValidation {
  if (new TextEncoder().encode(source).length > MAX_EXPRESSION_BYTES) {
    return { ok: false, error: `expression exceeds ${MAX_EXPRESSION_BYTES} bytes` };
  }
  try {
    const tokens = tokenize(source);
    new CelParser(tokens).parse();
    return { ok: true, error: null };
  } catch (err: unknown) {
    if (err instanceof CelSyntaxError) {
      return { ok: false, error: `${err.message} (at offset ${err.pos})` };
    }
    return { ok: false, error: err instanceof Error ? err.message : "invalid CEL syntax" };
  }
}
