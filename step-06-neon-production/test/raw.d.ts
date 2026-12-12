// Lets TypeScript accept `import sql from "x.sql?raw"` (Vite loads the file as a string).
declare module "*.sql?raw" {
  const sql: string;
  export default sql;
}
