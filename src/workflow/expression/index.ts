/**
 * Small, hand-written expression evaluator used by the array.operations node.
 *
 * The grammar is deliberately not Turing-complete: paths rooted at `item`,
 * `index` or `array`, literals, unary operators, arithmetic, comparison and
 * boolean logic. There are no calls, no assignments, no statements and no
 * access to the host process. Evaluation is pure: it only reads the provided
 * scope and never performs I/O.
 */

export type ExpressionRoot = "item" | "index" | "array";

export interface ExpressionScope {
  item: unknown;
  index: number;
  array: unknown[];
}

export interface CompiledExpression {
  readonly source: string;
  evaluate(scope: ExpressionScope): unknown;
}

const MAX_EXPRESSION_LENGTH = 512;
const MAX_NESTING_DEPTH = 32;
const MAX_PATH_SEGMENTS = 16;
const BLOCKED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const ROOTS = new Set(["item", "index", "array"]);

type TokenKind =
  "number" | "string" | "identifier" | "operator" | "punctuation" | "unsupported" | "eof";

interface Token {
  kind: TokenKind;
  value: string;
  position: number;
  literal?: string | number;
}

type ExpressionNode =
  | { kind: "literal"; value: unknown }
  | { kind: "path"; root: ExpressionRoot; segments: Array<string | number> }
  | { kind: "unary"; operator: "!" | "-" | "+"; argument: ExpressionNode }
  | { kind: "binary"; operator: string; left: ExpressionNode; right: ExpressionNode };

const OR_OPERATORS = new Set(["||"]);
const AND_OPERATORS = new Set(["&&"]);
const EQUALITY_OPERATORS = new Set(["==", "!=", "===", "!=="]);
const RELATIONAL_OPERATORS = new Set([">", ">=", "<", "<="]);
const ADDITIVE_OPERATORS = new Set(["+", "-"]);
const MULTIPLICATIVE_OPERATORS = new Set(["*", "/", "%"]);

/**
 * Compile an expression once, then evaluate it against many items.
 */
export function compileExpression(expression: string): CompiledExpression {
  if (typeof expression !== "string") {
    throw invalid("la expresión debe ser texto");
  }
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw invalid(`la expresión supera los ${MAX_EXPRESSION_LENGTH} caracteres`);
  }

  const parser = new ExpressionParser(tokenize(expression));
  const root = parser.parse();

  return {
    source: expression,
    evaluate(scope: ExpressionScope): unknown {
      return evaluateNode(root, scope);
    },
  };
}

/**
 * Parse and evaluate an expression in a single call.
 */
export function evaluateExpression(expression: string, scope: ExpressionScope): unknown {
  return compileExpression(expression).evaluate(scope);
}

class ExpressionParser {
  private cursor = 0;
  private nesting = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): ExpressionNode {
    if (this.peek().kind === "eof") {
      throw invalid("la expresión está vacía");
    }

    const node = this.parseOr();
    const token = this.peek();

    if (token.kind !== "eof") {
      if (token.kind === "unsupported" || (token.kind === "punctuation" && token.value === "(")) {
        throw notAllowed(token.value, token.position);
      }
      throw invalid(`contenido inesperado "${token.value}" en la posición ${token.position}`);
    }

    return node;
  }

  private parseOr(): ExpressionNode {
    return this.parseBinary(() => this.parseAnd(), OR_OPERATORS);
  }

  private parseAnd(): ExpressionNode {
    return this.parseBinary(() => this.parseEquality(), AND_OPERATORS);
  }

  private parseEquality(): ExpressionNode {
    return this.parseBinary(() => this.parseRelational(), EQUALITY_OPERATORS);
  }

  private parseRelational(): ExpressionNode {
    return this.parseBinary(() => this.parseAdditive(), RELATIONAL_OPERATORS);
  }

  private parseAdditive(): ExpressionNode {
    return this.parseBinary(() => this.parseMultiplicative(), ADDITIVE_OPERATORS);
  }

  private parseMultiplicative(): ExpressionNode {
    return this.parseBinary(() => this.parseUnary(), MULTIPLICATIVE_OPERATORS);
  }

  private parseBinary(
    operand: () => ExpressionNode,
    operators: ReadonlySet<string>
  ): ExpressionNode {
    let left = operand();

    for (;;) {
      const token = this.peek();
      if (token.kind !== "operator" || !operators.has(token.value)) {
        break;
      }

      this.advance();
      const right = operand();
      left = { kind: "binary", operator: token.value, left, right };
    }

    return left;
  }

  private parseUnary(): ExpressionNode {
    const token = this.peek();

    if (
      token.kind === "operator" &&
      (token.value === "!" || token.value === "-" || token.value === "+")
    ) {
      this.advance();
      this.enter();
      const argument = this.parseUnary();
      this.leave();
      return { kind: "unary", operator: token.value as "!" | "-" | "+", argument };
    }

    return this.parsePrimary();
  }

  private parsePrimary(): ExpressionNode {
    const token = this.peek();

    switch (token.kind) {
      case "number":
        this.advance();
        return { kind: "literal", value: token.literal as number };
      case "string":
        this.advance();
        return { kind: "literal", value: token.literal as string };
      case "identifier":
        this.advance();
        if (token.value === "true") {
          return { kind: "literal", value: true };
        }
        if (token.value === "false") {
          return { kind: "literal", value: false };
        }
        if (token.value === "null") {
          return { kind: "literal", value: null };
        }
        if (ROOTS.has(token.value)) {
          return this.parsePath(token);
        }
        throw notAllowed(token.value, token.position);
      case "punctuation":
        if (token.value === "(") {
          this.advance();
          this.enter();
          const inner = this.parseOr();
          this.leave();
          const closing = this.peek();
          if (!(closing.kind === "punctuation" && closing.value === ")")) {
            throw invalid(`se esperaba ")" en la posición ${closing.position}`);
          }
          this.advance();
          return inner;
        }
        throw notAllowed(token.value, token.position);
      case "unsupported":
        throw notAllowed(token.value, token.position);
      case "eof":
        throw invalid("la expresión está incompleta");
      default:
        throw invalid(`token inesperado "${token.value}" en la posición ${token.position}`);
    }
  }

  private parsePath(rootToken: Token): ExpressionNode {
    const segments: Array<string | number> = [];

    for (;;) {
      const token = this.peek();

      if (token.kind === "punctuation" && token.value === ".") {
        this.advance();
        const name = this.peek();
        if (name.kind !== "identifier") {
          throw invalid(`se esperaba un nombre de propiedad en la posición ${name.position}`);
        }
        this.advance();
        segments.push(this.readSegmentName(name));
      } else if (token.kind === "punctuation" && token.value === "[") {
        this.advance();
        const key = this.peek();

        if (key.kind === "number") {
          const numeric = key.literal as number;
          if (!Number.isInteger(numeric) || numeric < 0) {
            throw invalid(`índice no válido en la posición ${key.position}`);
          }
          this.advance();
          segments.push(numeric);
        } else if (key.kind === "string") {
          this.advance();
          segments.push(this.readSegmentName(key));
        } else {
          throw invalid(`clave no válida en la posición ${key.position}`);
        }

        const closing = this.peek();
        if (!(closing.kind === "punctuation" && closing.value === "]")) {
          throw invalid(`se esperaba "]" en la posición ${closing.position}`);
        }
        this.advance();
      } else {
        break;
      }

      if (segments.length > MAX_PATH_SEGMENTS) {
        throw invalid(`la ruta supera los ${MAX_PATH_SEGMENTS} segmentos permitidos`);
      }
    }

    return { kind: "path", root: rootToken.value as ExpressionRoot, segments };
  }

  private readSegmentName(token: Token): string {
    const name = token.kind === "string" ? String(token.literal) : token.value;
    if (BLOCKED_SEGMENTS.has(name)) {
      throw notAllowed(name, token.position);
    }
    return name;
  }

  private enter(): void {
    this.nesting += 1;
    if (this.nesting > MAX_NESTING_DEPTH) {
      throw invalid(`la expresión supera la profundidad máxima de ${MAX_NESTING_DEPTH}`);
    }
  }

  private leave(): void {
    this.nesting -= 1;
  }

  private peek(): Token {
    return this.tokens[this.cursor] ?? { kind: "eof", value: "", position: this.cursor + 1 };
  }

  private advance(): void {
    if (this.peek().kind !== "eof") {
      this.cursor += 1;
    }
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < source.length) {
    const character = source[index];

    if (character === " " || character === "\t" || character === "\n" || character === "\r") {
      index += 1;
      continue;
    }

    const position = index + 1;

    if (isDigit(character)) {
      const start = index;
      while (isDigit(source[index])) {
        index += 1;
      }
      if (source[index] === "." && isDigit(source[index + 1])) {
        index += 1;
        while (isDigit(source[index])) {
          index += 1;
        }
      }
      if (source[index] === "e" || source[index] === "E") {
        let exponent = index + 1;
        if (source[exponent] === "+" || source[exponent] === "-") {
          exponent += 1;
        }
        if (isDigit(source[exponent])) {
          exponent += 1;
          while (isDigit(source[exponent])) {
            exponent += 1;
          }
          index = exponent;
        }
      }
      const raw = source.slice(start, index);
      tokens.push({ kind: "number", value: raw, position, literal: Number(raw) });
      continue;
    }

    if (character === '"' || character === "'") {
      const quote = character;
      const start = index;
      index += 1;
      let value = "";
      let closed = false;

      while (index < source.length) {
        const current = source[index];
        if (current === quote) {
          index += 1;
          closed = true;
          break;
        }
        if (current === "\\") {
          const escaped = source[index + 1];
          switch (escaped) {
            case "\\":
              value += "\\";
              index += 2;
              break;
            case '"':
              value += '"';
              index += 2;
              break;
            case "'":
              value += "'";
              index += 2;
              break;
            case "n":
              value += "\n";
              index += 2;
              break;
            case "t":
              value += "\t";
              index += 2;
              break;
            default:
              throw invalid(`secuencia de escape no válida en la posición ${index + 1}`);
          }
          continue;
        }
        value += current;
        index += 1;
      }

      if (!closed) {
        throw invalid(`cadena sin cerrar en la posición ${start + 1}`);
      }

      tokens.push({ kind: "string", value, position, literal: value });
      continue;
    }

    if (isIdentifierStart(character)) {
      const start = index;
      index += 1;
      while (isIdentifierPart(source[index])) {
        index += 1;
      }
      tokens.push({ kind: "identifier", value: source.slice(start, index), position });
      continue;
    }

    const three = source.slice(index, index + 3);
    if (three === "===" || three === "!==") {
      tokens.push({ kind: "operator", value: three, position });
      index += 3;
      continue;
    }

    const two = source.slice(index, index + 2);
    if (["==", "!=", ">=", "<=", "&&", "||"].includes(two)) {
      tokens.push({ kind: "operator", value: two, position });
      index += 2;
      continue;
    }
    if (two === "=>") {
      tokens.push({ kind: "unsupported", value: two, position });
      index += 2;
      continue;
    }

    if ("+-*/%!><".includes(character)) {
      tokens.push({ kind: "operator", value: character, position });
      index += 1;
      continue;
    }

    if ("().[]".includes(character)) {
      tokens.push({ kind: "punctuation", value: character, position });
      index += 1;
      continue;
    }

    tokens.push({ kind: "unsupported", value: character, position });
    index += 1;
  }

  tokens.push({ kind: "eof", value: "", position: source.length + 1 });
  return tokens;
}

function evaluateNode(node: ExpressionNode, scope: ExpressionScope): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "path":
      return readPath(node, scope);
    case "unary": {
      const value = evaluateNode(node.argument, scope);
      switch (node.operator) {
        case "!":
          return !value;
        case "-":
          return -Number(value);
        case "+":
          return Number(value);
        default:
          return undefined;
      }
    }
    case "binary":
      return evaluateBinary(node, scope);
    default:
      return undefined;
  }
}

function evaluateBinary(
  node: Extract<ExpressionNode, { kind: "binary" }>,
  scope: ExpressionScope
): unknown {
  const operator = node.operator;

  if (operator === "&&") {
    if (!evaluateNode(node.left, scope)) {
      return false;
    }
    return Boolean(evaluateNode(node.right, scope));
  }

  if (operator === "||") {
    if (evaluateNode(node.left, scope)) {
      return true;
    }
    return Boolean(evaluateNode(node.right, scope));
  }

  const left = evaluateNode(node.left, scope);
  const right = evaluateNode(node.right, scope);

  switch (operator) {
    case "==":
      return looseEquals(left, right);
    case "!=":
      return !looseEquals(left, right);
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case ">":
      return Number(left) > Number(right);
    case ">=":
      return Number(left) >= Number(right);
    case "<":
      return Number(left) < Number(right);
    case "<=":
      return Number(left) <= Number(right);
    case "+":
      return add(left, right);
    case "-":
      return Number(left) - Number(right);
    case "*":
      return Number(left) * Number(right);
    case "/":
      return Number(left) / Number(right);
    case "%":
      return Number(left) % Number(right);
    default:
      return undefined;
  }
}

function readPath(
  node: Extract<ExpressionNode, { kind: "path" }>,
  scope: ExpressionScope
): unknown {
  let value: unknown;

  switch (node.root) {
    case "item":
      value = scope.item;
      break;
    case "index":
      value = scope.index;
      break;
    case "array":
      value = scope.array;
      break;
    default:
      return undefined;
  }

  for (const segment of node.segments) {
    if (value === null || value === undefined) {
      return undefined;
    }
    if (typeof value === "object" || typeof value === "string") {
      value = (value as Record<string | number, unknown>)[segment];
    } else {
      return undefined;
    }
  }

  return value;
}

function add(left: unknown, right: unknown): unknown {
  if (typeof left === "string" || typeof right === "string") {
    return String(left) + String(right);
  }
  return Number(left) + Number(right);
}

function looseEquals(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }

  const leftNullish = left === null || left === undefined;
  const rightNullish = right === null || right === undefined;
  if (leftNullish || rightNullish) {
    return leftNullish && rightNullish;
  }

  if (
    typeof left === "object" ||
    typeof right === "object" ||
    typeof left === "function" ||
    typeof right === "function"
  ) {
    return false;
  }

  const leftType = typeof left;
  const rightType = typeof right;
  if (leftType === rightType) {
    return false;
  }

  if (
    leftType === "boolean" ||
    rightType === "boolean" ||
    leftType === "number" ||
    rightType === "number"
  ) {
    return Number(left) === Number(right);
  }

  return false;
}

function notAllowed(token: string, position: number): Error {
  return new Error(`Expresión no permitida: ${token} en la posición ${position}`);
}

function invalid(detail: string): Error {
  return new Error(`Expresión inválida: ${detail}`);
}

function isDigit(value: string | undefined): boolean {
  return value !== undefined && value >= "0" && value <= "9";
}

function isIdentifierStart(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const code = value.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || value === "_" || value === "$"
  );
}

function isIdentifierPart(value: string | undefined): boolean {
  return isIdentifierStart(value) || isDigit(value);
}
