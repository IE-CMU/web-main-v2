import "dotenv/config";

function getEnv(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  const trimmed = value.trim();

  const hasDoubleQuotes = trimmed.startsWith('"') && trimmed.endsWith('"');
  const hasSingleQuotes = trimmed.startsWith("'") && trimmed.endsWith("'");

  if (trimmed.length >= 2 && (hasDoubleQuotes || hasSingleQuotes)) {
    return trimmed.slice(1, -1).trim();
  }

  return trimmed;
} 

//--------------- Database ----------------
// const DATABASE_URL = getEnv("DATABASE_URL");
// const DATABASE_AUTH_TOKEN = getEnv("DATABASE_AUTH_TOKEN");
const DB_FILE_NAME = getEnv("DB_FILE_NAME");

export { DB_FILE_NAME };
