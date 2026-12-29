// Barrel for schema-builder format exporters. The pure generators live in the
// sibling modules (each unit-tested); these thin wrappers turn them into
// file downloads to plug into the export menu, mirroring exportUtils' pattern.
import { downloadBlob } from '../exportUtils';
import { toPlantUML } from './erdText';
import { toPrisma, toTypeScript, toSQLAlchemy, toDjango } from './ormModels';
import { toJSONSchema, toOpenAPISchemas } from './jsonSchema';
import { toGraphQL, toZod, toDrizzle } from './webCodegen';
import { toPydantic, toJavaJPA, toGoGORM } from './backendModels';
import { toAvro, toProtobuf, toMarkdownDict } from './dataFormats';
import { toSequelize, toTypeORM, toKnexMigration } from './nodeOrms';
import { toEFCore, toActiveRecord, toEcto, toAlembic } from './polyglotOrms';

// Import parsers (textual schema authoring) — re-exported for the reverse-engineer flow.
export { fromDBML } from './dbml';
export { fromPrisma } from './fromPrisma';
export { fromJSONSchema } from './fromJSONSchema';
export { fromMermaid } from './fromMermaid';
export { fromGraphQL, fromProtobuf, fromAvro } from './moreImporters';
export { fromDocuments, fromElasticMapping, fromLineProtocol } from './fromNoSql';

const dl = (text, name, mime = 'text/plain;charset=utf-8') => {
  downloadBlob(new Blob([text], { type: mime }), name);
  return { success: true };
};

export const exportPlantUML   = (m, r, c) => dl(toPlantUML(m, r, c), 'schema.puml');
export const exportPrisma     = (m, r, c) => dl(toPrisma(m, r, c), 'schema.prisma');
export const exportTypeScript = (m, r, c) => dl(toTypeScript(m, r, c), 'schema.ts');
export const exportSQLAlchemy = (m, r, c) => dl(toSQLAlchemy(m, r, c), 'models.py');
export const exportDjango     = (m, r, c) => dl(toDjango(m, r, c), 'models_django.py');
export const exportJSONSchema = (m, r, c) => dl(toJSONSchema(m, r, c), 'schema.schema.json', 'application/json');
export const exportOpenAPI    = (m, r, c) => dl(toOpenAPISchemas(m, r, c), 'openapi-schemas.json', 'application/json');
export const exportGraphQL    = (m, r, c) => dl(toGraphQL(m, r, c), 'schema.graphql');
export const exportZod        = (m, r, c) => dl(toZod(m, r, c), 'schemas.zod.ts');
export const exportDrizzle    = (m, r, c) => dl(toDrizzle(m, r, c), 'schema.drizzle.ts');
export const exportPydantic   = (m, r, c) => dl(toPydantic(m, r, c), 'models_pydantic.py');
export const exportJavaJPA    = (m, r, c) => dl(toJavaJPA(m, r, c), 'entities.java');
export const exportGoGORM     = (m, r, c) => dl(toGoGORM(m, r, c), 'models_gorm.go');
export const exportAvro       = (m, r, c) => dl(toAvro(m, r, c), 'schema.avsc', 'application/json');
export const exportProtobuf   = (m, r, c) => dl(toProtobuf(m, r, c), 'schema.proto');
export const exportMarkdownDict = (m, r, c) => dl(toMarkdownDict(m, r, c), 'data-dictionary.md', 'text/markdown;charset=utf-8');
export const exportSequelize    = (m, r, c) => dl(toSequelize(m, r, c), 'models.sequelize.js');
export const exportTypeORM      = (m, r, c) => dl(toTypeORM(m, r, c), 'entities.typeorm.ts');
export const exportKnex         = (m, r, c) => dl(toKnexMigration(m, r, c), 'migration.knex.js');
export const exportEFCore       = (m, r, c) => dl(toEFCore(m, r, c), 'Models.cs');
export const exportActiveRecord = (m, r, c) => dl(toActiveRecord(m, r, c), 'schema.rb');
export const exportEcto         = (m, r, c) => dl(toEcto(m, r, c), 'schemas.ecto.ex');
export const exportAlembic      = (m, r, c) => dl(toAlembic(m, r, c), 'migration.alembic.py');
