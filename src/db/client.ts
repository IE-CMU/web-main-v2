import { drizzle } from "drizzle-orm/libsql/node";
import {  DB_FILE_NAME } from "@lib/env"; 

// const db = drizzle({
//   connection: {
//     url: DATABASE_URL,
//     authToken: DATABASE_AUTH_TOKEN,
//   },
// });
// You can specify any property from the libsql connection options
const db = drizzle({ connection: { url: DB_FILE_NAME! } });

export { db };
