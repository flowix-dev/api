import "dotenv/config";
import mongoose from "mongoose";
import { NodeDefinition } from "../models/NodeDefinition";
import { NodeDataType } from "../types/NodeDataType";

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017/flowix";

const seedNodeDefinitions = [
  {
    name: "No Operation",
    title: { en: "No Operation", es: "Sin operación" },
    fnKey: "noop",
    category: "utility",
    version: 1,
    scope: "workflow",
    description: {
      en: "Passes through without doing anything. Useful for testing flows or as a reference point.",
      es: "Pasa a través sin hacer nada. Útil para probar flujos o como punto de referencia.",
    },
    inputs: [],
    outputs: [
      {
        key: "result",
        type: NodeDataType.STRING,
        description: { en: "Execution confirmation", es: "Confirmación de ejecución" },
      },
    ],
  },
  {
    name: "Delay",
    title: { en: "Delay", es: "Retardo" },
    fnKey: "delay",
    category: "utility",
    version: 1,
    publicTool: true,
    description: {
      en: "Waits a number of milliseconds before continuing to the next node.",
      es: "Espera una cantidad de milisegundos antes de continuar con el siguiente nodo.",
    },
    inputs: [
      {
        key: "delay",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1000,
        description: { en: "Delay in milliseconds", es: "Retardo en milisegundos" },
      },
    ],
    outputs: [
      {
        key: "delayed",
        type: NodeDataType.BOOLEAN,
        description: { en: "Whether the delay was applied", es: "Indica si se aplicó el retardo" },
      },
      {
        key: "delayMs",
        type: NodeDataType.NUMBER,
        description: { en: "Actual delay in milliseconds", es: "Retardo real en milisegundos" },
      },
    ],
  },
  {
    name: "Random Number",
    title: { en: "Random Number", es: "Número aleatorio" },
    fnKey: "random.number",
    category: "utility",
    version: 1,
    publicTool: true,
    inputs: [
      {
        key: "min",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0,
        description: { en: "Minimum value of the range", es: "Valor mínimo del rango" },
      },
      {
        key: "max",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Maximum value of the range", es: "Valor máximo del rango" },
      },
      {
        key: "integer",
        type: NodeDataType.BOOLEAN,
        input: "select",
        options: ["true", "false"],
        required: false,
        defaultValue: "true",
        description: {
          en: "true for integer, false for decimal",
          es: "true para entero, false para decimal",
        },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.NUMBER,
        description: { en: "Generated random number", es: "Número aleatorio generado" },
      },
    ],
  },
  {
    name: "Get Date/Time",
    title: { en: "Get Date/Time", es: "Obtener fecha y hora" },
    fnKey: "datetime.get",
    category: "utility",
    version: 1,
    publicTool: true,
    inputs: [
      {
        key: "timezone",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Time zone (e.g. America/Argentina/Buenos_Aires). Empty = server local time zone",
          es: "Zona horaria (ej: America/Argentina/Buenos_Aires). Vacío = zona local del servidor",
        },
      },
    ],
    outputs: [
      {
        key: "year",
        type: NodeDataType.NUMBER,
        description: { en: "Year (e.g. 2026)", es: "Año (ej: 2026)" },
      },
      {
        key: "month",
        type: NodeDataType.NUMBER,
        description: { en: "Month (1-12)", es: "Mes (1-12)" },
      },
      {
        key: "day",
        type: NodeDataType.NUMBER,
        description: { en: "Day of the month (1-31)", es: "Día del mes (1-31)" },
      },
      {
        key: "hour",
        type: NodeDataType.NUMBER,
        description: { en: "Hour (0-23)", es: "Hora (0-23)" },
      },
      {
        key: "minute",
        type: NodeDataType.NUMBER,
        description: { en: "Minute (0-59)", es: "Minuto (0-59)" },
      },
      {
        key: "second",
        type: NodeDataType.NUMBER,
        description: { en: "Second (0-59)", es: "Segundo (0-59)" },
      },
      {
        key: "iso",
        type: NodeDataType.STRING,
        description: { en: "Date/time in ISO 8601 format", es: "Fecha/hora en formato ISO 8601" },
      },
      {
        key: "timestamp",
        type: NodeDataType.NUMBER,
        description: { en: "Timestamp in milliseconds", es: "Timestamp en milisegundos" },
      },
    ],
  },
  {
    name: "Math Operation",
    title: { en: "Math Operation", es: "Operación matemática" },
    fnKey: "math.operation",
    category: "math",
    version: 1,
    publicTool: true,
    inputs: [
      {
        key: "a",
        type: NodeDataType.NUMBER,
        input: "number",
        required: true,
        defaultValue: 0,
        description: { en: "First value", es: "Primer valor" },
      },
      {
        key: "b",
        type: NodeDataType.NUMBER,
        input: "number",
        required: true,
        defaultValue: 0,
        description: { en: "Second value", es: "Segundo valor" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["suma", "resta", "multiplicacion", "division", "potencia", "raiz", "modulo"],
        required: false,
        defaultValue: "suma",
        description: {
          en: "Operation to perform (root = a-th root of b)",
          es: "Operación a realizar (raiz = raíz a-ésima de b)",
        },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.NUMBER,
        description: { en: "Result of the operation", es: "Resultado de la operación" },
      },
    ],
  },
  {
    name: "HTTP Request",
    title: { en: "HTTP Request", es: "Solicitud HTTP" },
    fnKey: "http.request",
    category: "actions",
    version: 1,
    publicTool: true,
    description: {
      en: "Makes an HTTP request (GET/POST/PUT/DELETE/PATCH) to a URL and returns the status, data and response headers.",
      es: "Realiza una solicitud HTTP (GET/POST/PUT/DELETE/PATCH) a una URL y devuelve el status, los datos y los headers de la respuesta.",
    },
    inputs: [
      {
        key: "url",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Request URL", es: "URL de la solicitud" },
      },
      {
        key: "method",
        type: NodeDataType.STRING,
        input: "select",
        options: ["GET", "POST", "PUT", "DELETE", "PATCH"],
        required: false,
        defaultValue: "GET",
        description: {
          en: "HTTP method (GET, POST, PUT, DELETE)",
          es: "Método HTTP (GET, POST, PUT, DELETE)",
        },
      },
      {
        key: "headers",
        type: NodeDataType.OBJECT,
        input: "none",
        required: false,
        description: {
          en: "Request headers as JSON object",
          es: "Headers de la solicitud como objeto JSON",
        },
      },
      {
        key: "body",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: { en: "Request body", es: "Cuerpo de la solicitud" },
      },
      {
        key: "authType",
        type: NodeDataType.STRING,
        input: "select",
        options: ["none", "bearer", "basic", "api_key"],
        required: false,
        defaultValue: "none",
        description: {
          en: "Automatic authentication type",
          es: "Tipo de autenticación automática",
        },
      },
      {
        key: "authToken",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Token for Bearer auth (sk-..., token-...)",
          es: "Token para Bearer auth (sk-..., token-...)",
        },
      },
      {
        key: "authUsername",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Username for Basic auth", es: "Username para Basic auth" },
      },
      {
        key: "authPassword",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Password for Basic auth", es: "Password para Basic auth" },
      },
      {
        key: "authApiKey",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "API Key for api_key auth", es: "API Key para api_key auth" },
      },
      {
        key: "authKeyName",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "X-API-Key",
        description: {
          en: "Name of the header/query param for the API key",
          es: "Nombre del header/query param para API key",
        },
      },
      {
        key: "authKeyLocation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["header", "query"],
        required: false,
        defaultValue: "header",
        description: {
          en: "API key location (header or query param)",
          es: "Ubicación de la API key (header o query param)",
        },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP status code", es: "Código de estado HTTP" },
      },
      {
        key: "data",
        type: NodeDataType.ANY,
        description: { en: "Response body", es: "Cuerpo de la respuesta" },
      },
      {
        key: "headers",
        type: NodeDataType.OBJECT,
        description: { en: "Response headers", es: "Headers de la respuesta" },
      },
    ],
  },
  {
    name: "Web Search",
    title: { en: "Web Search", es: "Búsqueda web" },
    fnKey: "web.search",
    category: "actions",
    version: 1,
    publicTool: true,
    inputs: [
      {
        key: "query",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Search query", es: "Consulta de búsqueda" },
      },
      {
        key: "maxResults",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 5,
        description: { en: "Maximum results (1-10)", es: "Máximo de resultados (1-10)" },
      },
    ],
    outputs: [
      {
        key: "summary",
        type: NodeDataType.STRING,
        description: {
          en: "Formatted summary of the results",
          es: "Resumen formateado de los resultados",
        },
      },
      {
        key: "results",
        type: NodeDataType.ANY_ARRAY,
        description: {
          en: "Array of results (title, snippet, url)",
          es: "Array de resultados (title, snippet, url)",
        },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of results found", es: "Cantidad de resultados encontrados" },
      },
    ],
  },
  {
    name: "Number Formatter",
    title: { en: "Number Formatter", es: "Formatear número" },
    fnKey: "number.format",
    category: "utility",
    version: 1,
    publicTool: true,
    inputs: [
      {
        key: "value",
        type: NodeDataType.NUMBER,
        input: "number",
        required: true,
        description: { en: "Number to format", es: "Número a formatear" },
      },
      {
        key: "format",
        type: NodeDataType.STRING,
        input: "select",
        options: ["decimal", "currency", "percentage", "compact", "scientific"],
        required: false,
        defaultValue: "decimal",
        description: { en: "Format type", es: "Tipo de formato" },
      },
      {
        key: "decimals",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 2,
        description: { en: "Number of decimals", es: "Cantidad de decimales" },
      },
      {
        key: "currency",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "USD",
        description: {
          en: "Currency code (USD, EUR, ARS, etc.)",
          es: "Código de moneda (USD, EUR, ARS, etc.)",
        },
      },
      {
        key: "locale",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "en-US",
        description: { en: "Locale (en-US, es-AR, etc.)", es: "Locale (en-US, es-AR, etc.)" },
      },
    ],
    outputs: [
      {
        key: "formatted",
        type: NodeDataType.STRING,
        description: { en: "Formatted number", es: "Número formateado" },
      },
      {
        key: "value",
        type: NodeDataType.NUMBER,
        description: { en: "Original value", es: "Valor original" },
      },
    ],
  },
  {
    name: "Date Formatter",
    title: { en: "Date Formatter", es: "Formatear fecha" },
    fnKey: "date.format",
    category: "utility",
    version: 1,
    publicTool: true,
    inputs: [
      {
        key: "date",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "ISO date (empty = now)", es: "Fecha ISO (vacío = ahora)" },
      },
      {
        key: "format",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "DD/MM/YYYY HH:mm",
        description: {
          en: "Format: YYYY, MM, DD, HH, mm, ss",
          es: "Formato: YYYY, MM, DD, HH, mm, ss",
        },
      },
      {
        key: "timezone",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Time zone (e.g. America/Argentina/Buenos_Aires)",
          es: "Zona horaria (ej: America/Argentina/Buenos_Aires)",
        },
      },
    ],
    outputs: [
      {
        key: "formatted",
        type: NodeDataType.STRING,
        description: { en: "Formatted date", es: "Fecha formateada" },
      },
      {
        key: "date",
        type: NodeDataType.STRING,
        description: { en: "Full ISO date", es: "Fecha ISO completa" },
      },
      {
        key: "relative",
        type: NodeDataType.STRING,
        description: {
          en: "Relative time (X hours ago, etc.)",
          es: "Tiempo relativo (hace X horas, etc.)",
        },
      },
      {
        key: "timestamp",
        type: NodeDataType.NUMBER,
        description: { en: "Timestamp in ms", es: "Timestamp en ms" },
      },
    ],
  },
  {
    name: "Counter",
    title: { en: "Counter", es: "Contador" },
    fnKey: "counter",
    category: "utility",
    version: 1,
    inputs: [
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["increment", "decrement", "reset", "set"],
        required: false,
        defaultValue: "increment",
        description: { en: "Operation to perform", es: "Operación a realizar" },
      },
      {
        key: "step",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1,
        description: {
          en: "Increment/decrement value (or value for set)",
          es: "Valor de incremento/decremento (o valor para set)",
        },
      },
      {
        key: "start",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0,
        description: { en: "Initial value (for reset)", es: "Valor inicial (para reset)" },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.NUMBER,
        description: { en: "Current counter value", es: "Valor actual del contador" },
      },
      {
        key: "previousValue",
        type: NodeDataType.NUMBER,
        description: { en: "Previous value", es: "Valor anterior" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        description: { en: "Operation performed", es: "Operación realizada" },
      },
    ],
  },
  {
    name: "Accumulator",
    title: { en: "Accumulator", es: "Acumulador" },
    fnKey: "accumulator",
    category: "utility",
    version: 1,
    inputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "Value to accumulate", es: "Valor a acumular" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["append", "prepend", "flatten", "count", "sum", "reset"],
        required: false,
        defaultValue: "append",
        description: { en: "Accumulation operation", es: "Operación de acumulación" },
      },
      {
        key: "separator",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Separator for join", es: "Separador para join" },
      },
    ],
    outputs: [
      {
        key: "items",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Accumulated array", es: "Array acumulado" },
      },
      {
        key: "result",
        type: NodeDataType.ANY,
        description: {
          en: "Result (array or number depending on the operation)",
          es: "Resultado (array o número según operación)",
        },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of items", es: "Cantidad de items" },
      },
    ],
  },
  {
    name: "Webhook Wait",
    title: { en: "Webhook Wait", es: "Esperar webhook" },
    fnKey: "webhook.wait",
    category: "utility",
    version: 1,
    inputs: [
      {
        key: "timeout",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 300,
        description: {
          en: "Timeout in seconds (default 300 = 5 min)",
          es: "Timeout en segundos (default 300 = 5 min)",
        },
      },
    ],
    outputs: [
      {
        key: "data",
        type: NodeDataType.ANY,
        description: { en: "Data received from the webhook", es: "Datos recibidos del webhook" },
      },
      {
        key: "receivedAt",
        type: NodeDataType.STRING,
        description: { en: "Date/time received", es: "Fecha/hora de recepción" },
      },
    ],
  },
  {
    name: "Retry",
    title: { en: "Retry", es: "Reintentar" },
    fnKey: "retry",
    category: "utility",
    version: 1,
    inputs: [
      {
        key: "nodeDefinitionId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "ID of the node to retry", es: "ID del nodo a reintentar" },
      },
      {
        key: "maxRetries",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 3,
        description: { en: "Maximum number of retries", es: "Cantidad máxima de reintentos" },
      },
      {
        key: "initialDelay",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1,
        description: { en: "Initial delay in seconds", es: "Delay inicial en segundos" },
      },
      {
        key: "maxDelay",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 30,
        description: { en: "Maximum delay in seconds", es: "Delay máximo en segundos" },
      },
      {
        key: "backoffMultiplier",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 2,
        description: { en: "Backoff multiplier", es: "Multiplicador de backoff" },
      },
    ],
    outputs: [
      {
        key: "attempts",
        type: NodeDataType.NUMBER,
        description: { en: "Attempts made", es: "Intentos realizados" },
      },
      {
        key: "success",
        type: NodeDataType.BOOLEAN,
        description: { en: "Whether it succeeded", es: "Si tuvo éxito" },
      },
    ],
  },
  {
    name: "AI Chat",
    title: { en: "AI Chat", es: "Chat con IA" },
    fnKey: "ai.chat",
    category: "ai",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "model",
        type: NodeDataType.STRING,
        input: "select",
        options: [
          "gpt-5-nano",
          "gpt-5.4-nano",
          "gpt-5.5",
          "claude-sonnet-4-6",
          "claude-opus-4-8",
          "gemini-3.1-flash-lite",
          "gemini-3.1-flash",
          "openai/gpt-5.3-chat",
          "reka/reka-edge",
        ],
        required: false,
        defaultValue: "gpt-5-nano",
        description: {
          en: "Model to use (requires Puter connected)",
          es: "Modelo a usar (requiere Puter conectado)",
        },
      },
      {
        key: "system",
        type: NodeDataType.STRING,
        input: "textarea",
        required: false,
        description: { en: "Optional system prompt", es: "Prompt de sistema opcional" },
      },
      {
        key: "messages",
        type: NodeDataType.JSON,
        input: "textarea",
        required: true,
        description: {
          en: 'JSON messages, e.g. [{"role":"user","content":"hola"}]',
          es: 'Mensajes JSON, ej: [{"role":"user","content":"hola"}]',
        },
      },
      {
        key: "temperature",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0.7,
        description: { en: "Temperature (0-2)", es: "Temperatura (0-2)" },
      },
      {
        key: "maxTokens",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 2048,
        description: {
          en: "Maximum tokens in the response",
          es: "Máximo de tokens en la respuesta",
        },
      },
    ],
    outputs: [
      {
        key: "response",
        type: NodeDataType.STRING,
        description: { en: "Generated response", es: "Respuesta generada" },
      },
      {
        key: "model",
        type: NodeDataType.STRING,
        description: { en: "Model used", es: "Modelo usado" },
      },
    ],
  },
  {
    name: "AI Assistant",
    title: { en: "AI Assistant", es: "Asistente de IA" },
    fnKey: "ai.assistant",
    category: "ai",
    version: 1,

    inputs: [
      {
        key: "assistantId",
        type: NodeDataType.STRING,
        input: "select",
        options: [],
        required: true,
        description: {
          en: "Assistant to use (from the Assistants section)",
          es: "Asistente a usar (los de la sección Asistentes)",
        },
      },
      {
        key: "prompt",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Prompt to send to the assistant", es: "Prompt a enviar al asistente" },
      },
    ],
    outputs: [
      {
        key: "response",
        type: NodeDataType.STRING,
        description: { en: "Assistant response", es: "Respuesta del asistente" },
      },
      {
        key: "assistantName",
        type: NodeDataType.STRING,
        description: { en: "Assistant name", es: "Nombre del asistente" },
      },
      {
        key: "model",
        type: NodeDataType.STRING,
        description: { en: "Model used", es: "Modelo usado" },
      },
    ],
  },
  {
    name: "Gmail Send Email",
    title: { en: "Gmail Send Email", es: "Enviar email con Gmail" },
    fnKey: "gmail.send",
    category: "email",
    version: 1,
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Gmail account", es: "Conectá tu cuenta de Gmail" },
      },
      {
        key: "to",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Recipient email", es: "Email del destinatario" },
      },
      {
        key: "subject",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Email subject", es: "Asunto del email" },
      },
      {
        key: "body",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Email body (plain text)", es: "Cuerpo del email (texto plano)" },
      },
    ],
    outputs: [
      {
        key: "messageId",
        type: NodeDataType.STRING,
        description: { en: "Message ID from Gmail", es: "ID del mensaje de Gmail" },
      },
    ],
  },
  {
    name: "Outlook Send Email",
    title: { en: "Outlook Send Email", es: "Enviar email con Outlook" },
    fnKey: "outlook.send",
    category: "email",
    version: 1,

    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Outlook account", es: "Conectá tu cuenta de Outlook" },
      },
      {
        key: "to",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Recipient email", es: "Email del destinatario" },
      },
      {
        key: "subject",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Email subject", es: "Asunto del email" },
      },
      {
        key: "body",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Email body (plain text)", es: "Cuerpo del email (texto plano)" },
      },
    ],
    outputs: [
      {
        key: "messageId",
        type: NodeDataType.STRING,
        description: { en: "Message ID from Outlook", es: "ID del mensaje de Outlook" },
      },
    ],
  },
  {
    name: "Stringify Object",
    title: { en: "Stringify Object", es: "Serializar objeto" },
    fnKey: "json.stringify",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "Object or value to convert", es: "Objeto o dato a convertir" },
      },
    ],
    outputs: [
      {
        key: "text",
        type: NodeDataType.STRING,
        description: { en: "Object serialized as text", es: "Objeto serializado como texto" },
      },
    ],
  },
  {
    name: "Parse Object",
    title: { en: "Parse Object", es: "Parsear objeto" },
    fnKey: "json.parse",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "text",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "JSON text to parse", es: "Texto JSON a parsear" },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: { en: "Parsed value", es: "Valor parseado" },
      },
    ],
  },
  {
    name: "Get Value From Object",
    title: { en: "Get Value From Object", es: "Obtener valor de objeto" },
    fnKey: "json.get",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "object",
        type: NodeDataType.OBJECT,
        input: "none",
        required: true,
        description: { en: "Source object", es: "Objeto de origen" },
      },
      {
        key: "key",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Key to read", es: "Clave a leer" },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: { en: "Value of the key", es: "Valor de la clave" },
      },
    ],
  },
  {
    name: "Get Array Element",
    title: { en: "Get Array Element", es: "Obtener elemento de array" },
    fnKey: "array.get",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "array",
        type: NodeDataType.ANY_ARRAY,
        input: "none",
        required: true,
        description: {
          en: "Array or string (treated as an array of characters)",
          es: "Array o string (se trata como array de caracteres)",
        },
      },
      {
        key: "index",
        type: NodeDataType.NUMBER,
        input: "number",
        required: true,
        defaultValue: 0,
        description: { en: "Index of the element to get", es: "Índice del elemento a obtener" },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: { en: "Element at the index position", es: "Elemento en la posición index" },
      },
    ],
  },
  {
    name: "Array Aggregate",
    title: { en: "Array Aggregate", es: "Agregación de array" },
    fnKey: "array.aggregate",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "array",
        type: NodeDataType.NUMBER_ARRAY,
        input: "none",
        required: true,
        description: { en: "Array of numbers to process", es: "Array de números a procesar" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["sum", "avg", "max", "min"],
        required: false,
        defaultValue: "sum",
        description: {
          en: "Operation to apply to the array",
          es: "Operación a aplicar sobre el array",
        },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.NUMBER,
        description: { en: "Result of the operation", es: "Resultado de la operación" },
      },
    ],
  },
  {
    name: "Array Length",
    title: { en: "Array Length", es: "Longitud de array" },
    fnKey: "array.length",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "value",
        type: NodeDataType.ANY_ARRAY,
        input: "none",
        required: true,
        description: { en: "Array or string to measure", es: "Array o string a medir" },
      },
    ],
    outputs: [
      {
        key: "length",
        type: NodeDataType.NUMBER,
        description: { en: "Number of elements", es: "Cantidad de elementos" },
      },
    ],
  },
  {
    name: "Array Operations",
    title: { en: "Array Operations", es: "Operaciones de array" },
    fnKey: "array.operations",
    category: "data",
    version: 1,
    scope: "workflow",
    publicTool: false,

    inputs: [
      {
        key: "array",
        type: NodeDataType.ANY_ARRAY,
        input: "none",
        required: true,
        description: { en: "Array to operate on", es: "Array a operar" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["push", "join", "filter", "map", "concat", "slice"],
        required: false,
        defaultValue: "push",
        description: { en: "Operation to apply", es: "Operación a aplicar" },
      },
      {
        key: "value",
        type: NodeDataType.ANY_ARRAY,
        input: "none",
        required: false,
        description: {
          en: "Element to add (push) or another array (concat)",
          es: "Elemento a agregar (push) u otro array (concat)",
        },
      },
      {
        key: "separator",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "",
        description: { en: "Separator for join", es: "Separador para join" },
      },
      {
        key: "start",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0,
        description: { en: "Start index for slice", es: "Índice inicial para slice" },
      },
      {
        key: "end",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        description: {
          en: "End index for slice (optional)",
          es: "Índice final para slice (opcional)",
        },
      },
      {
        key: "expression",
        type: NodeDataType.STRING,
        input: "textarea",
        required: false,
        description: {
          en: "Expression for filter/map. Paths: item, index, array. Operators: || && == != === !== > >= < <= + - * / %. Max 512 characters. E.g. item.price > 5 && item.stock > 0",
          es: "Expresión para filter/map. Rutas: item, index, array. Operadores: || && == != === !== > >= < <= + - * / %. Máximo 512 caracteres. Ej: item.price > 5 && item.stock > 0",
        },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.ANY,
        description: { en: "Result (array or string)", es: "Resultado (array o string)" },
      },
    ],
  },
  {
    name: "Text Operations",
    title: { en: "Text Operations", es: "Operaciones de texto" },
    fnKey: "text.operations",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "text",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Text to process", es: "Texto a procesar" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["split", "replace", "slice", "upper", "lower", "trim"],
        required: false,
        defaultValue: "trim",
        description: { en: "Operation to apply", es: "Operación a aplicar" },
      },
      {
        key: "separator",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: ",",
        description: { en: "Separator for split", es: "Separador para split" },
      },
      {
        key: "search",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Text to search for in replace", es: "Texto a buscar para replace" },
      },
      {
        key: "replacement",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "",
        description: {
          en: "Replacement text (all occurrences)",
          es: "Texto de reemplazo (todas las ocurrencias)",
        },
      },
      {
        key: "start",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0,
        description: { en: "Start index for slice", es: "Índice inicial para slice" },
      },
      {
        key: "end",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        description: {
          en: "End index for slice (optional)",
          es: "Índice final para slice (opcional)",
        },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.ANY,
        description: { en: "Result (string or array)", es: "Resultado (string o array)" },
      },
    ],
  },
  {
    name: "Compare",
    title: { en: "Compare", es: "Comparar" },
    fnKey: "is.true",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "value1",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "First value to compare", es: "Primer valor a comparar" },
      },
      {
        key: "value2",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "Second value to compare", es: "Segundo valor a comparar" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["=", ">", "<", ">=", "<=", "!="],
        required: false,
        defaultValue: "=",
        description: { en: "Comparison operation", es: "Operación de comparación" },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.BOOLEAN,
        description: {
          en: "Comparison result (true/false)",
          es: "Resultado de la comparación (true/false)",
        },
      },
    ],
  },
  {
    name: "Gate",
    title: { en: "Gate", es: "Compuerta" },
    fnKey: "gate",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "input",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: {
          en: "Input that triggers the gate (receives data from another node)",
          es: "Entrada que activa el gate (recibe datos de otro nodo)",
        },
      },
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "text",
        required: false,
        description: {
          en: "Value to pass when the gate is triggered",
          es: "Valor a pasar cuando se activa el gate",
        },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: {
          en: "Value the gate passes when triggered",
          es: "Valor que pasa el gate cuando se activa",
        },
      },
    ],
  },
  {
    name: "If/Else",
    title: { en: "If/Else", es: "Si/Si no" },
    fnKey: "if.else",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "value1",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "First value to compare", es: "Primer valor a comparar" },
      },
      {
        key: "value2",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "Second value to compare", es: "Segundo valor a comparar" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["=", ">", "<", ">=", "<="],
        required: false,
        defaultValue: "=",
        description: { en: "Comparison operation", es: "Operación de comparación" },
      },
    ],
    outputs: [
      {
        key: "true",
        type: NodeDataType.ANY,
        description: {
          en: "Output when the condition is true",
          es: "Salida cuando la condición es verdadera",
        },
      },
      {
        key: "false",
        type: NodeDataType.ANY,
        description: {
          en: "Output when the condition is false",
          es: "Salida cuando la condición es falsa",
        },
      },
    ],
  },
  {
    name: "OR Gate",
    title: { en: "OR Gate", es: "Compuerta OR" },
    fnKey: "or.gate",
    category: "logic",
    version: 1,
    scope: "workflow",
    activationMode: "any",
    inputs: [
      {
        key: "input1",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: {
          en: "First input (triggered by any of them)",
          es: "Primera entrada (se activa con cualquiera)",
        },
      },
      {
        key: "input2",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: { en: "Second input", es: "Segunda entrada" },
      },
      {
        key: "input3",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: { en: "Third input", es: "Tercera entrada" },
      },
      {
        key: "input4",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: { en: "Fourth input", es: "Cuarta entrada" },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: {
          en: "Data from the first input that receives data",
          es: "Dato de la primera entrada que recibe datos",
        },
      },
    ],
  },
  {
    name: "Switch",
    title: { en: "Switch", es: "Switch" },
    fnKey: "switch",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "none",
        required: true,
        description: { en: "Value to evaluate", es: "Valor a evaluar" },
      },
      {
        key: "cases",
        type: NodeDataType.STRING,
        input: "textarea",
        required: false,
        defaultValue: "",
        description: {
          en: 'Comma-separated cases. Use quotes (single or double) to include commas or other quotes, e.g. activo, pendiente, "en espera"',
          es: 'Casos separados por coma. Usá comillas (simples o dobles) para incluir comas u otras comillas, ej: activo, pendiente, "en espera"',
        },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: {
          en: "Data from the first input that receives data",
          es: "Dato de la primera entrada que recibe datos",
        },
      },
    ],
  },
  {
    name: "Return/End",
    title: { en: "Return/End", es: "Retornar / Fin" },
    fnKey: "return.end",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: {
          en: "Value to return as the workflow result",
          es: "Valor a devolver como resultado del workflow",
        },
      },
    ],
    outputs: [],
  },
  {
    name: "Try/Catch",
    title: { en: "Try/Catch", es: "Intentar / Capturar" },
    fnKey: "try.catch",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: { en: "Value to pass to the try block", es: "Valor a pasar al bloque try" },
      },
    ],
    outputs: [
      {
        key: "try",
        type: NodeDataType.ANY,
        description: {
          en: "Triggers when the try block starts",
          es: "Se activa cuando comienza el bloque try",
        },
      },
      {
        key: "catch",
        type: NodeDataType.ANY,
        description: {
          en: "Triggers if any node in the try block fails, with the error",
          es: "Se activa si algún nodo del bloque try falla, con el error",
        },
      },
    ],
  },
  {
    name: "While",
    title: { en: "While", es: "Mientras" },
    fnKey: "while",
    category: "logic",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "condition",
        type: NodeDataType.BOOLEAN,
        input: "none",
        required: true,
        description: {
          en: "Boolean condition - re-evaluated before each iteration",
          es: "Condición booleana - se re-evalúa antes de cada iteración",
        },
      },
    ],
    outputs: [
      {
        key: "true",
        type: NodeDataType.ANY,
        description: { en: "Triggers if condition is true", es: "Se activa si condition es true" },
      },
      {
        key: "false",
        type: NodeDataType.ANY,
        description: {
          en: "Triggers if condition is false",
          es: "Se activa si condition es false",
        },
      },
    ],
  },
  {
    name: "Set Variable",
    title: { en: "Set Variable", es: "Establecer variable" },
    fnKey: "variable.set",
    category: "data",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "variable",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "Variable name (e.g. contador)",
          es: "Nombre de la variable (ej: contador)",
        },
      },
      {
        key: "type",
        type: NodeDataType.STRING,
        input: "select",
        options: ["string", "number", "boolean", "object"],
        required: false,
        defaultValue: "string",
        description: { en: "Type of the value to store", es: "Tipo del valor a almacenar" },
      },
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "text",
        required: false,
        description: {
          en: "Value to assign (cast to the selected type)",
          es: "Valor a asignar (se castea al type seleccionado)",
        },
      },
    ],
    outputs: [
      {
        key: "key",
        type: NodeDataType.STRING,
        description: { en: "Variable name", es: "Nombre de la variable" },
      },
      {
        key: "value",
        type: NodeDataType.ANY,
        description: { en: "Assigned value", es: "Valor asignado" },
      },
    ],
  },
  {
    name: "Get Variable",
    title: { en: "Get Variable", es: "Obtener variable" },
    fnKey: "variable.get",
    category: "data",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "variable",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Global variable name", es: "Nombre de la variable global" },
      },
    ],
    outputs: [
      {
        key: "value",
        type: NodeDataType.ANY,
        description: { en: "Variable value", es: "Valor de la variable" },
      },
    ],
  },
  {
    name: "File Upload",
    title: { en: "File Upload", es: "Subir archivo" },
    fnKey: "file.upload",
    category: "files",
    version: 1,

    inputs: [
      {
        key: "file",
        type: NodeDataType.FILE,
        input: "file",
        required: true,
        description: {
          en: "File to upload (chosen at run time)",
          es: "Archivo a subir (se elige al ejecutar)",
        },
      },
    ],
    outputs: [
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "URL of the uploaded file", es: "URL del archivo subido" },
      },
      {
        key: "key",
        type: NodeDataType.STRING,
        description: { en: "S3 key of the file", es: "Clave S3 del archivo" },
      },
      {
        key: "name",
        type: NodeDataType.STRING,
        description: { en: "Original file name", es: "Nombre original del archivo" },
      },
      {
        key: "size",
        type: NodeDataType.NUMBER,
        description: { en: "Size in bytes", es: "Tamaño en bytes" },
      },
      { key: "type", type: NodeDataType.STRING, description: { en: "MIME type", es: "Tipo MIME" } },
    ],
  },
  {
    name: "File Parser",
    title: { en: "File Parser", es: "Parser de archivos" },
    fnKey: "file.parser",
    category: "files",
    version: 1,

    inputs: [
      {
        key: "url",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "File URL (output of File Upload)",
          es: "URL del archivo (salida de File Upload)",
        },
      },
    ],
    outputs: [
      {
        key: "text",
        type: NodeDataType.STRING,
        description: { en: "Extracted content", es: "Contenido extraído" },
      },
      {
        key: "format",
        type: NodeDataType.STRING,
        description: { en: "Detected format", es: "Formato detectado" },
      },
      {
        key: "rows",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Parsed rows (csv/xlsx)", es: "Filas parseadas (csv/xlsx)" },
      },
    ],
  },
  {
    name: "Template",
    title: { en: "Template", es: "Plantilla" },
    fnKey: "template.render",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "template",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: {
          en: "Text with placeholders {{clave}} or {{a.b}}",
          es: "Texto con placeholders {{clave}} o {{a.b}}",
        },
      },
      {
        key: "values",
        type: NodeDataType.OBJECT,
        input: "textarea",
        required: false,
        defaultValue: "{}",
        description: { en: "Object with the values (JSON)", es: "Objeto con los valores (JSON)" },
      },
    ],
    outputs: [
      {
        key: "text",
        type: NodeDataType.STRING,
        description: { en: "Rendered template", es: "Template renderizado" },
      },
    ],
  },
  {
    name: "Object Operations",
    title: { en: "Object Operations", es: "Operaciones de objeto" },
    fnKey: "object.operations",
    category: "data",
    version: 1,
    publicTool: true,

    inputs: [
      {
        key: "mode",
        type: NodeDataType.STRING,
        input: "select",
        options: ["merge", "set"],
        required: false,
        defaultValue: "merge",
        description: {
          en: "merge: combine objects · set: assign a key",
          es: "merge: combinar objetos · set: asignar una clave",
        },
      },
      {
        key: "object1",
        type: NodeDataType.OBJECT,
        input: "textarea",
        required: false,
        description: { en: "First object for merge (JSON)", es: "Primer objeto para merge (JSON)" },
      },
      {
        key: "object2",
        type: NodeDataType.OBJECT,
        input: "textarea",
        required: false,
        description: {
          en: "Second object for merge (JSON, wins on conflict)",
          es: "Segundo objeto para merge (JSON, gana en conflicto)",
        },
      },
      {
        key: "object",
        type: NodeDataType.OBJECT,
        input: "textarea",
        required: false,
        description: { en: "Base object for set (JSON)", es: "Objeto base para set (JSON)" },
      },
      {
        key: "key",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Key to assign (set)", es: "Clave a asignar (set)" },
      },
      {
        key: "value",
        type: NodeDataType.ANY,
        input: "none",
        required: false,
        description: { en: "Value to assign (set)", es: "Valor a asignar (set)" },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.OBJECT,
        description: { en: "Resulting object", es: "Objeto resultante" },
      },
    ],
  },
  {
    name: "Slack Send Message",
    title: { en: "Slack Send Message", es: "Enviar mensaje a Slack" },
    fnKey: "slack.send",
    category: "notifications",
    version: 1,

    inputs: [
      {
        key: "webhookUrl",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Slack Incoming Webhook URL", es: "URL del Incoming Webhook de Slack" },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Message to send", es: "Mensaje a enviar" },
      },
      {
        key: "channel",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Optional channel (#general)", es: "Canal opcional (#general)" },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      { key: "data", type: NodeDataType.ANY, description: { en: "Response", es: "Respuesta" } },
    ],
  },
  {
    name: "Discord Send Message",
    title: { en: "Discord Send Message", es: "Enviar mensaje a Discord" },
    fnKey: "discord.send",
    category: "notifications",
    version: 1,

    inputs: [
      {
        key: "webhookUrl",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Discord Webhook URL", es: "URL del Webhook de Discord" },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Message to send", es: "Mensaje a enviar" },
      },
      {
        key: "username",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Optional username", es: "Nombre de usuario opcional" },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      { key: "data", type: NodeDataType.ANY, description: { en: "Response", es: "Respuesta" } },
    ],
  },
  {
    name: "Telegram Send Message",
    title: { en: "Telegram Send Message", es: "Enviar mensaje a Telegram" },
    fnKey: "telegram.send",
    category: "notifications",
    version: 1,

    inputs: [
      {
        key: "botToken",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Bot token (from @BotFather)", es: "Token del bot (de @BotFather)" },
      },
      {
        key: "chatId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Chat ID (user or group)", es: "ID del chat (usuario o grupo)" },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Message to send", es: "Mensaje a enviar" },
      },
      {
        key: "parseMode",
        type: NodeDataType.STRING,
        input: "select",
        options: ["", "HTML", "Markdown"],
        required: false,
        defaultValue: "",
        description: { en: "Message format", es: "Formato del mensaje" },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      { key: "data", type: NodeDataType.ANY, description: { en: "Response", es: "Respuesta" } },
    ],
  },
  {
    name: "Airtable List Records",
    title: { en: "Airtable List Records", es: "Listar registros de Airtable" },
    fnKey: "airtable.list",
    category: "integrations",
    version: 1,

    inputs: [
      {
        key: "token",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "Airtable Personal Access Token",
          es: "Personal Access Token de Airtable",
        },
      },
      {
        key: "baseId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Base ID", es: "ID de la base" },
      },
      {
        key: "tableName",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Table name", es: "Nombre de la tabla" },
      },
      {
        key: "limit",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Maximum records", es: "Máximo de registros" },
      },
      {
        key: "view",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Optional view", es: "Vista opcional" },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      {
        key: "records",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Raw records", es: "Registros crudos" },
      },
      {
        key: "rows",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Rows (id + fields)", es: "Filas (id + campos)" },
      },
    ],
  },
  {
    name: "Airtable Append Record",
    title: { en: "Airtable Append Record", es: "Agregar registro a Airtable" },
    fnKey: "airtable.append",
    category: "integrations",
    version: 1,

    inputs: [
      {
        key: "token",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "Airtable Personal Access Token",
          es: "Personal Access Token de Airtable",
        },
      },
      {
        key: "baseId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Base ID", es: "ID de la base" },
      },
      {
        key: "tableName",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Table name", es: "Nombre de la tabla" },
      },
      {
        key: "fields",
        type: NodeDataType.OBJECT,
        input: "textarea",
        required: true,
        description: { en: "Record fields (JSON)", es: "Campos del registro (JSON)" },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      { key: "data", type: NodeDataType.ANY, description: { en: "Response", es: "Respuesta" } },
    ],
  },
  {
    name: "Notion Create Page",
    title: { en: "Notion Create Page", es: "Crear página en Notion" },
    fnKey: "notion.createPage",
    category: "integrations",
    version: 1,

    inputs: [
      {
        key: "token",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Notion Integration Token", es: "Integration Token de Notion" },
      },
      {
        key: "databaseId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Database ID", es: "ID de la base de datos" },
      },
      {
        key: "properties",
        type: NodeDataType.OBJECT,
        input: "textarea",
        required: true,
        description: {
          en: "Page properties (JSON, according to the database schema)",
          es: "Propiedades de la página (JSON, según el schema de la base)",
        },
      },
      {
        key: "children",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Optional child blocks (JSON array)",
          es: "Bloques hijos opcionales (JSON array)",
        },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "Page ID", es: "ID de la página" },
      },
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "Page URL", es: "URL de la página" },
      },
      {
        key: "page",
        type: NodeDataType.OBJECT,
        description: { en: "Full page", es: "Página completa" },
      },
    ],
  },
  {
    name: "Notion Read Database",
    title: { en: "Notion Read Database", es: "Leer base de datos de Notion" },
    fnKey: "notion.readDatabase",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "token",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Notion Integration Token", es: "Integration Token de Notion" },
      },
      {
        key: "databaseId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Database ID", es: "ID de la base de datos" },
      },
      {
        key: "pageSize",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Maximum pages (1-100)", es: "Máximo de páginas (1-100)" },
      },
    ],
    outputs: [
      {
        key: "pages",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Pages with properties", es: "Páginas con propiedades" },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of pages", es: "Cantidad de páginas" },
      },
      {
        key: "hasMore",
        type: NodeDataType.BOOLEAN,
        description: { en: "Whether there are more pages", es: "Si hay más páginas" },
      },
      {
        key: "nextCursor",
        type: NodeDataType.STRING,
        description: { en: "Pagination cursor", es: "Cursor para paginación" },
      },
    ],
  },
  {
    name: "Notion Query Database",
    title: { en: "Notion Query Database", es: "Consultar base de datos de Notion" },
    fnKey: "notion.queryDatabase",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "token",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Notion Integration Token", es: "Integration Token de Notion" },
      },
      {
        key: "databaseId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Database ID", es: "ID de la base de datos" },
      },
      {
        key: "filterProperty",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Property to filter by", es: "Propiedad para filtrar" },
      },
      {
        key: "filterValue",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Filter value", es: "Valor del filtro" },
      },
      {
        key: "sortProperty",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Property to sort by", es: "Propiedad para ordenar" },
      },
      {
        key: "sortDirection",
        type: NodeDataType.STRING,
        input: "select",
        options: ["ascending", "descending"],
        required: false,
        defaultValue: "descending",
        description: { en: "Sort direction", es: "Dirección del orden" },
      },
      {
        key: "pageSize",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Maximum pages", es: "Máximo de páginas" },
      },
    ],
    outputs: [
      {
        key: "pages",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Filtered pages", es: "Páginas filtradas" },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of results", es: "Cantidad de resultados" },
      },
    ],
  },
  {
    name: "Notion Update Page",
    title: { en: "Notion Update Page", es: "Actualizar página de Notion" },
    fnKey: "notion.updatePage",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "token",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Notion Integration Token", es: "Integration Token de Notion" },
      },
      {
        key: "pageId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "ID of the page to update", es: "ID de la página a actualizar" },
      },
      {
        key: "properties",
        type: NodeDataType.JSON,
        input: "textarea",
        required: true,
        description: { en: "Properties to update (JSON)", es: "Propiedades a actualizar (JSON)" },
      },
    ],
    outputs: [
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "Page ID", es: "ID de la página" },
      },
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "Page URL", es: "URL de la página" },
      },
      {
        key: "lastEdited",
        type: NodeDataType.STRING,
        description: { en: "Last edited", es: "Última edición" },
      },
    ],
  },
  {
    name: "Google Calendar Create Event",
    title: { en: "Google Calendar Create Event", es: "Crear evento en Google Calendar" },
    fnKey: "google.calendar.createEvent",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "accessToken",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Google access token", es: "Token de acceso de Google" },
      },
      {
        key: "calendarId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "primary",
        description: { en: "Calendar ID", es: "ID del calendario" },
      },
      {
        key: "summary",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Event title", es: "Título del evento" },
      },
      {
        key: "description",
        type: NodeDataType.STRING,
        input: "textarea",
        required: false,
        description: { en: "Event description", es: "Descripción del evento" },
      },
      {
        key: "start",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Start date/time (ISO 8601)", es: "Fecha/hora inicio (ISO 8601)" },
      },
      {
        key: "end",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "End date/time (ISO 8601)", es: "Fecha/hora fin (ISO 8601)" },
      },
      {
        key: "location",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Location", es: "Ubicación" },
      },
      {
        key: "timezone",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "UTC",
        description: { en: "Time zone", es: "Zona horaria" },
      },
    ],
    outputs: [
      {
        key: "eventId",
        type: NodeDataType.STRING,
        description: { en: "Event ID", es: "ID del evento" },
      },
      {
        key: "htmlLink",
        type: NodeDataType.STRING,
        description: { en: "Event URL", es: "URL del evento" },
      },
      {
        key: "status",
        type: NodeDataType.STRING,
        description: { en: "Event status", es: "Estado del evento" },
      },
    ],
  },
  {
    name: "Google Calendar List Events",
    title: { en: "Google Calendar List Events", es: "Listar eventos de Google Calendar" },
    fnKey: "google.calendar.listEvents",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "accessToken",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Google access token", es: "Token de acceso de Google" },
      },
      {
        key: "calendarId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "primary",
        description: { en: "Calendar ID", es: "ID del calendario" },
      },
      {
        key: "timeMin",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Minimum date/time (ISO 8601)", es: "Fecha/hora mínima (ISO 8601)" },
      },
      {
        key: "timeMax",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Maximum date/time (ISO 8601)", es: "Fecha/hora máxima (ISO 8601)" },
      },
      {
        key: "maxResults",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 10,
        description: { en: "Maximum events", es: "Máximo de eventos" },
      },
      {
        key: "query",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Search in titles/descriptions", es: "Buscar en títulos/descripciones" },
      },
      {
        key: "timezone",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "UTC",
        description: { en: "Time zone", es: "Zona horaria" },
      },
    ],
    outputs: [
      {
        key: "events",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "List of events", es: "Lista de eventos" },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of events", es: "Cantidad de eventos" },
      },
    ],
  },
  {
    name: "Google Sheets",
    title: { en: "Google Sheets", es: "Google Sheets" },
    fnKey: "google.sheets",
    category: "integrations",
    version: 1,

    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Google account", es: "Conectá tu cuenta de Google" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["append", "read", "list", "update"],
        required: false,
        defaultValue: "append",
        description: {
          en: "append: add rows · read: read range · list: list sheets · update: write range",
          es: "append: agregar filas · read: leer rango · list: listar hojas · update: escribir rango",
        },
      },
      {
        key: "spreadsheetId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Spreadsheet ID (from the URL)", es: "ID del spreadsheet (de la URL)" },
      },
      {
        key: "sheetName",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "Sheet1",
        description: { en: "Sheet name", es: "Nombre de la hoja" },
      },
      {
        key: "values",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: 'Rows to add (JSON array of arrays), e.g. [["a",1],["b",2]]',
          es: 'Filas a agregar (JSON array de arrays), ej: [["a",1],["b",2]]',
        },
      },
      {
        key: "range",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "A1",
        description: { en: "Range to read (read)", es: "Rango a leer (read)" },
      },
    ],
    outputs: [
      { key: "result", type: NodeDataType.ANY, description: { en: "Response", es: "Respuesta" } },
      {
        key: "values",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Values read (read)", es: "Valores leídos (read)" },
      },
    ],
  },
  {
    name: "Google Docs",
    title: { en: "Google Docs", es: "Google Docs" },
    fnKey: "google.docs",
    category: "integrations",
    version: 1,

    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Google account", es: "Conectá tu cuenta de Google" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["create", "list", "read", "update"],
        required: false,
        defaultValue: "create",
        description: {
          en: "create: create · list: list · read: read · update: replace text",
          es: "create: crear · list: listar · read: leer · update: reemplazar texto",
        },
      },
      {
        key: "title",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Document title (create)", es: "Título del documento (create)" },
      },
      {
        key: "content",
        type: NodeDataType.STRING,
        input: "textarea",
        required: false,
        description: {
          en: "Document content (create, plain text)",
          es: "Contenido del documento (create, texto plano)",
        },
      },
      {
        key: "documentId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Document ID (read/update)", es: "ID del documento (read/update)" },
      },
      {
        key: "find",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Text to replace (update)", es: "Texto a reemplazar (update)" },
      },
      {
        key: "replacement",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "",
        description: {
          en: "Replacement text (update, all occurrences)",
          es: "Texto de reemplazo (update, todas las ocurrencias)",
        },
      },
    ],
    outputs: [
      {
        key: "documentId",
        type: NodeDataType.STRING,
        description: { en: "Document ID", es: "ID del documento" },
      },
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "Document URL", es: "URL del documento" },
      },
      {
        key: "files",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "List of documents (list)", es: "Lista de documentos (list)" },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        description: { en: "Extracted text (read)", es: "Texto extraído (read)" },
      },
      {
        key: "occurrencesReplaced",
        type: NodeDataType.NUMBER,
        description: {
          en: "Occurrences replaced (update)",
          es: "Ocurrencias reemplazadas (update)",
        },
      },
    ],
  },
  {
    name: "Google Slides",
    title: { en: "Google Slides", es: "Google Slides" },
    fnKey: "google.slides",
    category: "integrations",
    version: 1,

    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Google account", es: "Conectá tu cuenta de Google" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["create", "list", "read", "update"],
        required: false,
        defaultValue: "create",
        description: {
          en: "create: create · list: list · read: read · update: add slide",
          es: "create: crear · list: listar · read: leer · update: agregar diapositiva",
        },
      },
      {
        key: "title",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Title (create) or title of the new slide (update)",
          es: "Título (create) o título de la nueva diapositiva (update)",
        },
      },
      {
        key: "presentationId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Presentation ID (read/update)",
          es: "ID de la presentación (read/update)",
        },
      },
    ],
    outputs: [
      {
        key: "presentationId",
        type: NodeDataType.STRING,
        description: { en: "Presentation ID", es: "ID de la presentación" },
      },
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "Presentation URL", es: "URL de la presentación" },
      },
      {
        key: "files",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "List of presentations (list)", es: "Lista de presentaciones (list)" },
      },
      {
        key: "slides",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Slides (read)", es: "Diapositivas (read)" },
      },
      {
        key: "slideCount",
        type: NodeDataType.NUMBER,
        description: { en: "Number of slides (read)", es: "Cantidad de diapositivas (read)" },
      },
      {
        key: "slideId",
        type: NodeDataType.STRING,
        description: {
          en: "ID of the new slide (update)",
          es: "ID de la nueva diapositiva (update)",
        },
      },
    ],
  },
  {
    name: "Stripe Charge",
    title: { en: "Stripe Charge", es: "Cobrar con Stripe" },
    fnKey: "stripe.charge",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "secretKey",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Stripe Secret Key (sk_...)", es: "Stripe Secret Key (sk_...)" },
      },
      {
        key: "amount",
        type: NodeDataType.NUMBER,
        input: "number",
        required: true,
        description: {
          en: "Amount in the base currency (e.g. 29.99)",
          es: "Monto en la moneda base (ej: 29.99)",
        },
      },
      {
        key: "currency",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        defaultValue: "usd",
        description: { en: "Currency (usd, eur, ars, etc.)", es: "Moneda (usd, eur, ars, etc.)" },
      },
      {
        key: "description",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Charge description", es: "Descripción del cargo" },
      },
      {
        key: "customerId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Customer ID (cus_...)", es: "ID del cliente (cus_...)" },
      },
      {
        key: "metadata",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: { en: "Additional metadata (JSON)", es: "Metadata adicional (JSON)" },
      },
    ],
    outputs: [
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "Payment intent ID", es: "ID del payment intent" },
      },
      {
        key: "status",
        type: NodeDataType.STRING,
        description: { en: "Payment status", es: "Estado del pago" },
      },
      {
        key: "amount",
        type: NodeDataType.NUMBER,
        description: { en: "Amount charged", es: "Monto cobrado" },
      },
      { key: "currency", type: NodeDataType.STRING, description: { en: "Currency", es: "Moneda" } },
      {
        key: "client_secret",
        type: NodeDataType.STRING,
        description: { en: "Client secret for frontend", es: "Client secret para frontend" },
      },
    ],
  },
  {
    name: "Stripe Customer",
    title: { en: "Stripe Customer", es: "Cliente de Stripe" },
    fnKey: "stripe.customer",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "secretKey",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Stripe Secret Key (sk_...)", es: "Stripe Secret Key (sk_...)" },
      },
      {
        key: "email",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Customer email", es: "Email del cliente" },
      },
      {
        key: "name",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Customer name", es: "Nombre del cliente" },
      },
      {
        key: "phone",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Phone", es: "Teléfono" },
      },
      {
        key: "description",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Description", es: "Descripción" },
      },
      {
        key: "metadata",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: { en: "Metadata (JSON)", es: "Metadata (JSON)" },
      },
    ],
    outputs: [
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "Customer ID (cus_...)", es: "ID del cliente (cus_...)" },
      },
      { key: "email", type: NodeDataType.STRING, description: { en: "Email", es: "Email" } },
      { key: "name", type: NodeDataType.STRING, description: { en: "Name", es: "Nombre" } },
      {
        key: "created",
        type: NodeDataType.NUMBER,
        description: { en: "Creation date", es: "Fecha de creación" },
      },
    ],
  },
  {
    name: "Stripe Subscription",
    title: { en: "Stripe Subscription", es: "Suscripción de Stripe" },
    fnKey: "stripe.subscription",
    category: "integrations",
    version: 1,
    inputs: [
      {
        key: "secretKey",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Stripe Secret Key (sk_...)", es: "Stripe Secret Key (sk_...)" },
      },
      {
        key: "customerId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Customer ID (cus_...)", es: "ID del cliente (cus_...)" },
      },
      {
        key: "priceId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Price ID (price_...)", es: "ID del precio (price_...)" },
      },
      {
        key: "trialDays",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0,
        description: { en: "Trial days", es: "Días de prueba" },
      },
      {
        key: "metadata",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: { en: "Metadata (JSON)", es: "Metadata (JSON)" },
      },
    ],
    outputs: [
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "Subscription ID", es: "ID de la suscripción" },
      },
      { key: "status", type: NodeDataType.STRING, description: { en: "Status", es: "Estado" } },
      {
        key: "current_period_end",
        type: NodeDataType.NUMBER,
        description: { en: "End of the current period", es: "Fin del período actual" },
      },
    ],
  },
  {
    name: "OpenAI Chat",
    title: { en: "OpenAI Chat", es: "Chat con OpenAI" },
    fnKey: "openai.chat",
    category: "ai",
    version: 1,
    inputs: [
      {
        key: "apiKey",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "OpenAI API Key (sk-...)", es: "API Key de OpenAI (sk-...)" },
      },
      {
        key: "model",
        type: NodeDataType.STRING,
        input: "select",
        options: [
          "gpt-4o",
          "gpt-4o-mini",
          "gpt-4-turbo",
          "gpt-4",
          "gpt-3.5-turbo",
          "o1-preview",
          "o1-mini",
        ],
        required: false,
        defaultValue: "gpt-4o-mini",
        description: { en: "Model to use", es: "Modelo a usar" },
      },
      {
        key: "system",
        type: NodeDataType.STRING,
        input: "textarea",
        required: false,
        description: { en: "System prompt", es: "Prompt de sistema" },
      },
      {
        key: "messages",
        type: NodeDataType.JSON,
        input: "textarea",
        required: true,
        description: {
          en: 'JSON messages, e.g. [{"role":"user","content":"hola"}]',
          es: 'Mensajes JSON, ej: [{"role":"user","content":"hola"}]',
        },
      },
      {
        key: "temperature",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 0.7,
        description: { en: "Temperature (0-2)", es: "Temperatura (0-2)" },
      },
      {
        key: "maxTokens",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 2048,
        description: { en: "Maximum tokens", es: "Máximo de tokens" },
      },
    ],
    outputs: [
      {
        key: "response",
        type: NodeDataType.STRING,
        description: { en: "Generated response", es: "Respuesta generada" },
      },
      {
        key: "model",
        type: NodeDataType.STRING,
        description: { en: "Model used", es: "Modelo usado" },
      },
      {
        key: "finishReason",
        type: NodeDataType.STRING,
        description: { en: "Finish reason", es: "Razón de finalización" },
      },
      {
        key: "totalTokens",
        type: NodeDataType.NUMBER,
        description: { en: "Total tokens used", es: "Total de tokens usados" },
      },
    ],
  },
  {
    name: "Supabase Query",
    title: { en: "Supabase Query", es: "Consulta a Supabase" },
    fnKey: "supabase.query",
    category: "database",
    version: 1,
    inputs: [
      {
        key: "supabaseUrl",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Your Supabase project URL", es: "URL de tu proyecto Supabase" },
      },
      {
        key: "apiKey",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Supabase anon/service key", es: "Supabase anon/service key" },
      },
      {
        key: "table",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Table name", es: "Nombre de la tabla" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["select", "insert", "update", "delete", "upsert"],
        required: false,
        defaultValue: "select",
        description: { en: "Operation to perform", es: "Operación a realizar" },
      },
      {
        key: "filter",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Filter (select: column=eq.value, delete/update: column=eq.value)",
          es: "Filtro (select: column=eq.value, delete/update: column=eq.value)",
        },
      },
      {
        key: "data",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Data for insert/update/upsert (JSON)",
          es: "Datos para insert/update/upsert (JSON)",
        },
      },
      {
        key: "limit",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Results limit", es: "Límite de resultados" },
      },
    ],
    outputs: [
      {
        key: "data",
        type: NodeDataType.ANY,
        description: { en: "Result of the operation", es: "Resultado de la operación" },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of records", es: "Cantidad de registros" },
      },
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
    ],
  },
  {
    name: "Firebase Query",
    title: { en: "Firebase Query", es: "Consulta a Firebase" },
    fnKey: "firebase.query",
    category: "database",
    version: 1,
    inputs: [
      {
        key: "projectId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Firebase project ID", es: "ID del proyecto Firebase" },
      },
      {
        key: "serviceAccountKey",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: {
          en: "Service Account Key (full JSON)",
          es: "Service Account Key (JSON completo)",
        },
      },
      {
        key: "collection",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Collection name", es: "Nombre de la colección" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["get", "list", "create", "update", "delete"],
        required: false,
        defaultValue: "get",
        description: { en: "Operation", es: "Operación" },
      },
      {
        key: "documentId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Document ID (get/update/delete)",
          es: "ID del documento (get/update/delete)",
        },
      },
      {
        key: "data",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: { en: "Data for create/update (JSON)", es: "Datos para create/update (JSON)" },
      },
      {
        key: "filterField",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Field to filter by (list)", es: "Campo para filtrar (list)" },
      },
      {
        key: "filterValue",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: { en: "Filter value (list)", es: "Valor del filtro (list)" },
      },
      {
        key: "limit",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Limit (list)", es: "Límite (list)" },
      },
    ],
    outputs: [
      { key: "data", type: NodeDataType.ANY, description: { en: "Result", es: "Resultado" } },
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
    ],
  },
  {
    name: "Mongo Query",
    title: { en: "Mongo Query", es: "Consulta a MongoDB" },
    fnKey: "mongo.query",
    category: "database",
    version: 1,

    inputs: [
      {
        key: "collection",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "Collection name", es: "Nombre de la colección" },
      },
      {
        key: "operation",
        type: NodeDataType.STRING,
        input: "select",
        options: ["find", "insertOne", "updateOne", "deleteOne", "count"],
        required: false,
        defaultValue: "find",
        description: { en: "Operation", es: "Operación" },
      },
      {
        key: "query",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        defaultValue: "{}",
        description: { en: "Filter (JSON)", es: "Filtro (JSON)" },
      },
      {
        key: "data",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Document or update (JSON) for insertOne/updateOne",
          es: "Documento o update (JSON) para insertOne/updateOne",
        },
      },
      {
        key: "limit",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 100,
        description: { en: "Maximum documents (find)", es: "Máximo de documentos (find)" },
      },
    ],
    outputs: [
      {
        key: "result",
        type: NodeDataType.ANY,
        description: { en: "Result of the operation", es: "Resultado de la operación" },
      },
    ],
  },
  {
    name: "Postgres Query",
    title: { en: "Postgres Query", es: "Consulta a PostgreSQL" },
    fnKey: "postgres.query",
    category: "database",
    version: 1,

    inputs: [
      {
        key: "connectionString",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "postgres://usuario:pass@host:puerto/db",
          es: "postgres://usuario:pass@host:puerto/db",
        },
      },
      {
        key: "query",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "SQL query", es: "Consulta SQL" },
      },
      {
        key: "params",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Parameters (JSON array) for $1, $2…",
          es: "Parámetros (JSON array) para $1, $2…",
        },
      },
    ],
    outputs: [
      {
        key: "rows",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Resulting rows", es: "Filas resultantes" },
      },
      {
        key: "rowCount",
        type: NodeDataType.NUMBER,
        description: { en: "Number of rows", es: "Cantidad de filas" },
      },
      { key: "fields", type: NodeDataType.ANY_ARRAY, description: { en: "Fields", es: "Campos" } },
    ],
  },
  {
    name: "MySQL Query",
    title: { en: "MySQL Query", es: "Consulta a MySQL" },
    fnKey: "mysql.query",
    category: "database",
    version: 1,

    inputs: [
      {
        key: "connectionString",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "mysql://usuario:pass@host:puerto/db",
          es: "mysql://usuario:pass@host:puerto/db",
        },
      },
      {
        key: "query",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "SQL query", es: "Consulta SQL" },
      },
      {
        key: "params",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: { en: "Parameters (JSON array) for ?", es: "Parámetros (JSON array) para ?" },
      },
    ],
    outputs: [
      { key: "result", type: NodeDataType.ANY, description: { en: "Result", es: "Resultado" } },
    ],
  },
  {
    name: "Webhook Trigger",
    title: { en: "Webhook Trigger", es: "Disparador de webhook" },
    fnKey: "webhook.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    description: {
      en: "Runs the workflow when an HTTP request is made to its external webhook URL.",
      es: "Ejecuta el workflow cuando se hace una solicitud HTTP a su URL de webhook externa.",
    },
    inputs: [],
    outputs: [
      {
        key: "data",
        type: NodeDataType.ANY,
        description: {
          en: "Webhook payload (POST /api/webhooks/:id)",
          es: "Payload del webhook (POST /api/webhooks/:id)",
        },
      },
    ],
  },
  {
    name: "Schedule Trigger",
    title: { en: "Schedule Trigger", es: "Disparador por horario" },
    fnKey: "schedule.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    description: {
      en: "Runs the workflow automatically on a cron schedule (defined interval/time rule).",
      es: "Ejecuta el workflow automáticamente según un cron (intervalo/regla de tiempo definida).",
    },
    inputs: [
      {
        key: "intervalSeconds",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 60,
        description: {
          en: "How often (in seconds) it runs",
          es: "Cada cuántos segundos se ejecuta",
        },
      },
    ],
    outputs: [
      {
        key: "timestamp",
        type: NodeDataType.STRING,
        description: { en: "ISO timestamp", es: "Marca de tiempo ISO" },
      },
      {
        key: "now",
        type: NodeDataType.NUMBER,
        description: { en: "Timestamp in ms", es: "Timestamp en ms" },
      },
    ],
  },
  {
    name: "Slack Trigger",
    title: { en: "Slack Trigger", es: "Disparador de Slack" },
    fnKey: "slack.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Slack workspace", es: "Conectá tu workspace de Slack" },
      },
      {
        key: "channelId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Channel ID to listen to (empty = any)",
          es: "ID del canal a escuchar (vacío = cualquiera)",
        },
      },
      {
        key: "timeout",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 300,
        description: {
          en: "Seconds to wait for a new message (default 300)",
          es: "Segundos a esperar por un mensaje nuevo (default 300)",
        },
      },
    ],
    outputs: [
      {
        key: "channel",
        type: NodeDataType.STRING,
        description: { en: "Channel the message came from", es: "Canal de donde vino el mensaje" },
      },
      {
        key: "user",
        type: NodeDataType.STRING,
        description: { en: "User who sent the message", es: "Usuario que envió el mensaje" },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        description: { en: "Message content", es: "Contenido del mensaje" },
      },
      {
        key: "team",
        type: NodeDataType.STRING,
        description: { en: "Slack workspace", es: "Workspace de Slack" },
      },
      {
        key: "timestamp",
        type: NodeDataType.STRING,
        description: { en: "Message timestamp", es: "Timestamp del mensaje" },
      },
      {
        key: "messageType",
        type: NodeDataType.STRING,
        description: { en: "channel, dm, or group", es: "channel, dm, o group" },
      },
    ],
  },
  {
    name: "Discord Trigger",
    title: { en: "Discord Trigger", es: "Disparador de Discord" },
    fnKey: "discord.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Discord bot", es: "Conectá tu bot de Discord" },
      },
      {
        key: "channelId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Channel ID to listen to (empty = any)",
          es: "ID del canal a escuchar (vacío = cualquiera)",
        },
      },
      {
        key: "timeout",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 300,
        description: {
          en: "Seconds to wait for a new message (default 300)",
          es: "Segundos a esperar por un mensaje nuevo (default 300)",
        },
      },
    ],
    outputs: [
      {
        key: "channelId",
        type: NodeDataType.STRING,
        description: { en: "Channel ID", es: "ID del canal" },
      },
      {
        key: "author",
        type: NodeDataType.STRING,
        description: { en: "User who sent the message", es: "Usuario que envió el mensaje" },
      },
      {
        key: "content",
        type: NodeDataType.STRING,
        description: { en: "Message content", es: "Contenido del mensaje" },
      },
      {
        key: "guildId",
        type: NodeDataType.STRING,
        description: { en: "Server ID (null in DMs)", es: "ID del servidor (null en DMs)" },
      },
      {
        key: "timestamp",
        type: NodeDataType.STRING,
        description: { en: "Message timestamp", es: "Timestamp del mensaje" },
      },
      {
        key: "messageType",
        type: NodeDataType.STRING,
        description: { en: "channel, dm, or group", es: "channel, dm, o group" },
      },
    ],
  },
  {
    name: "Gmail Trigger",
    title: { en: "Gmail Trigger", es: "Disparador de Gmail" },
    fnKey: "gmail.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    description: {
      en: "Waits until a new email arrives in the connected account. When it arrives, it triggers the workflow with the email data (sender, subject, body and date).",
      es: "Se queda esperando hasta recibir un email nuevo en la cuenta conectada. Al recibirlo, activa el workflow con los datos del email (remitente, asunto, cuerpo y fecha).",
    },
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Gmail account", es: "Conectá tu cuenta de Gmail" },
      },
      {
        key: "timeout",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 300,
        description: {
          en: "Seconds to wait for a new email (default 300)",
          es: "Segundos a esperar por un email nuevo (default 300)",
        },
      },
    ],
    outputs: [
      {
        key: "from",
        type: NodeDataType.STRING,
        description: { en: "Sender email", es: "Email del remitente" },
      },
      {
        key: "subject",
        type: NodeDataType.STRING,
        description: { en: "Email subject", es: "Asunto del email" },
      },
      {
        key: "body",
        type: NodeDataType.STRING,
        description: { en: "Email content", es: "Contenido del email" },
      },
      {
        key: "date",
        type: NodeDataType.STRING,
        description: { en: "Date received", es: "Fecha de recepción" },
      },
      {
        key: "attachments",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Attachments", es: "Archivos adjuntos" },
      },
    ],
  },
  {
    name: "Outlook Trigger",
    title: { en: "Outlook Trigger", es: "Disparador de Outlook" },
    fnKey: "outlook.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: { en: "Connect your Outlook account", es: "Conectá tu cuenta de Outlook" },
      },
      {
        key: "timeout",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 300,
        description: {
          en: "Seconds to wait for a new email (default 300)",
          es: "Segundos a esperar por un email nuevo (default 300)",
        },
      },
    ],
    outputs: [
      {
        key: "from",
        type: NodeDataType.STRING,
        description: { en: "Sender email", es: "Email del remitente" },
      },
      {
        key: "subject",
        type: NodeDataType.STRING,
        description: { en: "Email subject", es: "Asunto del email" },
      },
      {
        key: "body",
        type: NodeDataType.STRING,
        description: { en: "Email content", es: "Contenido del email" },
      },
      {
        key: "date",
        type: NodeDataType.STRING,
        description: { en: "Date received", es: "Fecha de recepción" },
      },
      {
        key: "attachments",
        type: NodeDataType.ANY_ARRAY,
        description: { en: "Attachments", es: "Archivos adjuntos" },
      },
    ],
  },
  {
    name: "WhatsApp Send Message",
    title: { en: "WhatsApp Send Message", es: "Enviar mensaje por WhatsApp" },
    fnKey: "whatsapp.send",
    category: "notifications",
    version: 1,
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: false,
        description: {
          en: "Connect your WhatsApp Business account (OAuth) — if you use it, no Access Token is needed",
          es: "Conectá tu cuenta de WhatsApp Business (OAuth) — si lo usás, no hace falta Access Token",
        },
      },
      {
        key: "phoneNumberId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Phone Number ID (from Meta Business) — leave it empty to auto-detect with credentials",
          es: "Phone Number ID (de Meta Business) — dejalo vacío para auto-detectar con credentials",
        },
      },
      {
        key: "accessToken",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "WhatsApp Business API Access Token (if you don't use credentials)",
          es: "Access Token de WhatsApp Business API (si no usás credentials)",
        },
      },
      {
        key: "to",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "Recipient phone number (with country code)",
          es: "Número de teléfono del destinatario (con código de país)",
        },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        input: "textarea",
        required: true,
        description: { en: "Message to send", es: "Mensaje a enviar" },
      },
    ],
    outputs: [
      {
        key: "status",
        type: NodeDataType.NUMBER,
        description: { en: "HTTP code", es: "Código HTTP" },
      },
      {
        key: "messageId",
        type: NodeDataType.STRING,
        description: { en: "ID of the sent message", es: "ID del mensaje enviado" },
      },
      {
        key: "data",
        type: NodeDataType.ANY,
        description: { en: "Full response", es: "Respuesta completa" },
      },
    ],
  },
  {
    name: "WhatsApp Trigger",
    title: { en: "WhatsApp Trigger", es: "Disparador de WhatsApp" },
    fnKey: "whatsapp.trigger",
    category: "triggers",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "credentials",
        type: NodeDataType.CREDENTIALS,
        input: "credentials",
        required: true,
        description: {
          en: "Connect your WhatsApp Business account",
          es: "Conectá tu cuenta de WhatsApp Business",
        },
      },
      {
        key: "phoneNumberId",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "WhatsApp Phone Number ID (empty = any number on your account)",
          es: "Phone Number ID de WhatsApp (vacío = cualquier número de tu cuenta)",
        },
      },
      {
        key: "timeout",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 300,
        description: {
          en: "Seconds to wait for a new message (default 300)",
          es: "Segundos a esperar por un mensaje nuevo (default 300)",
        },
      },
    ],
    outputs: [
      {
        key: "from",
        type: NodeDataType.STRING,
        description: { en: "Sender number", es: "Número del remitente" },
      },
      {
        key: "name",
        type: NodeDataType.STRING,
        description: { en: "Sender name", es: "Nombre del remitente" },
      },
      {
        key: "text",
        type: NodeDataType.STRING,
        description: { en: "Message content", es: "Contenido del mensaje" },
      },
      {
        key: "messageId",
        type: NodeDataType.STRING,
        description: { en: "Message ID", es: "ID del mensaje" },
      },
      {
        key: "timestamp",
        type: NodeDataType.STRING,
        description: { en: "Message timestamp", es: "Timestamp del mensaje" },
      },
    ],
  },
  {
    name: "Run Workflow",
    title: { en: "Run Workflow", es: "Ejecutar workflow" },
    fnKey: "run.workflow",
    category: "flow",
    version: 1,
    scope: "all",
    inputs: [
      {
        key: "workflowId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: {
          en: "Child workflow ID (double-click to open it)",
          es: "ID del workflow hijo (doble click para abrirlo)",
        },
      },
      {
        key: "inputCount",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1,
        description: { en: "Number of inputs", es: "Cantidad de inputs" },
      },
      {
        key: "outputCount",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1,
        description: { en: "Number of outputs", es: "Cantidad de outputs" },
      },
    ],
    outputs: [],
  },
  {
    name: "Get Inputs",
    title: { en: "Get Inputs", es: "Obtener inputs" },
    fnKey: "get.inputs",
    category: "flow",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "count",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1,
        description: {
          en: "Number of inputs received from the parent",
          es: "Cantidad de inputs que recibe del padre",
        },
      },
    ],
    outputs: [],
  },
  {
    name: "Send Outputs",
    title: { en: "Send Outputs", es: "Enviar outputs" },
    fnKey: "send.outputs",
    category: "flow",
    version: 1,
    scope: "workflow",
    inputs: [
      {
        key: "count",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 1,
        description: {
          en: "Number of outputs to send to the parent",
          es: "Cantidad de outputs a enviar al padre",
        },
      },
    ],
    outputs: [],
  },
  {
    name: "Create Workflow",
    title: { en: "Create Workflow", es: "Crear workflow" },
    fnKey: "create.workflow",
    category: "flow",
    version: 1,
    inputs: [
      {
        key: "name",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "New workflow name", es: "Nombre del nuevo workflow" },
      },
      {
        key: "nodes",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Workflow nodes (JSON array) — optional, creates an empty workflow if omitted",
          es: "Nodos del workflow (JSON array) — opcional, crea un workflow vacío si se omite",
        },
      },
      {
        key: "edges",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Workflow connections (JSON array) — optional",
          es: "Conexiones del workflow (JSON array) — opcional",
        },
      },
    ],
    outputs: [
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "ID of the created workflow", es: "ID del workflow creado" },
      },
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "URL to open the workflow", es: "URL para abrir el workflow" },
      },
      {
        key: "name",
        type: NodeDataType.STRING,
        description: { en: "Name of the created workflow", es: "Nombre del workflow creado" },
      },
    ],
  },
  {
    name: "Edit Workflow",
    title: { en: "Edit Workflow", es: "Editar workflow" },
    fnKey: "edit.workflow",
    category: "flow",
    version: 1,
    scope: "all",
    inputs: [
      {
        key: "workflowId",
        type: NodeDataType.STRING,
        input: "text",
        required: true,
        description: { en: "ID of the workflow to edit", es: "ID del workflow a editar" },
      },
      {
        key: "name",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "New workflow name (optional)",
          es: "Nuevo nombre del workflow (opcional)",
        },
      },
      {
        key: "nodes",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Full array of nodes — replaces the existing ones (optional)",
          es: "Array completo de nodos — reemplaza los existentes (opcional)",
        },
      },
      {
        key: "edges",
        type: NodeDataType.JSON,
        input: "textarea",
        required: false,
        description: {
          en: "Full array of connections — replaces the existing ones (optional)",
          es: "Array completo de conexiones — reemplaza las existentes (opcional)",
        },
      },
    ],
    outputs: [
      {
        key: "id",
        type: NodeDataType.STRING,
        description: { en: "ID of the edited workflow", es: "ID del workflow editado" },
      },
      {
        key: "url",
        type: NodeDataType.STRING,
        description: { en: "URL to open the workflow", es: "URL para abrir el workflow" },
      },
      {
        key: "name",
        type: NodeDataType.STRING,
        description: { en: "Workflow name", es: "Nombre del workflow" },
      },
      {
        key: "nodeCount",
        type: NodeDataType.NUMBER,
        description: { en: "Number of nodes", es: "Cantidad de nodos" },
      },
      {
        key: "edgeCount",
        type: NodeDataType.NUMBER,
        description: { en: "Number of connections", es: "Cantidad de conexiones" },
      },
    ],
  },
  {
    name: "List Workflows",
    title: { en: "List Workflows", es: "Listar workflows" },
    fnKey: "list.workflows",
    category: "flow",
    version: 1,
    inputs: [
      {
        key: "search",
        type: NodeDataType.STRING,
        input: "text",
        required: false,
        description: {
          en: "Search workflows by name (optional)",
          es: "Busca workflows por nombre (opcional)",
        },
      },
      {
        key: "limit",
        type: NodeDataType.NUMBER,
        input: "number",
        required: false,
        defaultValue: 50,
        description: {
          en: "Maximum results (1-200, default 50)",
          es: "Máximo de resultados (1-200, default 50)",
        },
      },
      {
        key: "includeChildren",
        type: NodeDataType.BOOLEAN,
        input: "none",
        required: false,
        defaultValue: false,
        description: {
          en: "If true, includes child workflows (sub-workflows)",
          es: "Si true, incluye workflows hijos (sub-workflows)",
        },
      },
    ],
    outputs: [
      {
        key: "workflows",
        type: NodeDataType.ANY_ARRAY,
        description: {
          en: "List of workflows (workflowId, name, parentWorkflowId, updatedAt, createdAt)",
          es: "Lista de workflows (workflowId, name, parentWorkflowId, updatedAt, createdAt)",
        },
      },
      {
        key: "count",
        type: NodeDataType.NUMBER,
        description: { en: "Number of results", es: "Cantidad de resultados" },
      },
    ],
  },
];

async function seed(): Promise<void> {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log("Connected to MongoDB");

    for (const def of seedNodeDefinitions) {
      const updated = await NodeDefinition.findOneAndUpdate(
        { fnKey: def.fnKey },
        { $set: def },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
      );
      console.log(
        `  Upserted "${updated.name}" (fnKey: ${updated.fnKey}, scope: ${updated.scope})`
      );
    }

    const seedFnKeys = seedNodeDefinitions.map((def) => def.fnKey);
    const removed = await NodeDefinition.deleteMany({
      fnKey: { $nin: seedFnKeys },
    });
    if (removed.deletedCount > 0) {
      console.log(`  Removed ${removed.deletedCount} obsolete definitions`);
    }

    console.log("\nSeed completed successfully");
  } catch (error) {
    console.error("Seed failed:", error);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
}

seed();
