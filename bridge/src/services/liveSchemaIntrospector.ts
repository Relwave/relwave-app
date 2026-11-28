/**
 * Live Schema Introspector
 *
 * Shared helper that introspects a live SQL or MongoDB connection
 * and normalizes it into a CanonicalSchemaAST.
 */

import { DBType } from "../types";
import type { CanonicalSchemaAST } from "../types/schemaDiff";
import type { DatabaseService } from "./databaseService";
import type { QueryExecutor } from "./queryExecutor";
import { mongoConnector, selectDb } from "../connectors/mongo";
import {
  normalizeLiveSqlSchemas,
  normalizeMongoIntrospection,
  type MongoIntrospectionInput,
} from "./schemaSnapshotNormalizer";

/**
 * Introspect a live database connection and return its CanonicalSchemaAST.
 */
export async function introspectLiveCanonicalAST(
  dbService: DatabaseService,
  queryExecutor: QueryExecutor,
  databaseId: string,
): Promise<CanonicalSchemaAST> {
  const { conn, dbType } = await dbService.getDatabaseConnection(databaseId);

  if (dbType === DBType.MONGODB) {
    const db = selectDb(conn as any);
    const rawInfos = await db.listCollections({}, { nameOnly: false }).toArray();
    const collections: MongoIntrospectionInput[] = [];

    for (const info of rawInfos) {
      const name = info.name;
      if (!name || name.startsWith("system.")) continue;
      const type = info.type === "view" ? "view" : "collection";
      let indexes: MongoIntrospectionInput["indexes"] = [];
      if (type === "collection") {
        try {
          const idxRes = await mongoConnector.listIndexes(conn as any, { collection: name });
          indexes = idxRes.indexes.map((idx) => ({
            name: idx.name,
            key: idx.key,
            unique: idx.unique,
            sparse: idx.sparse,
            expireAfterSeconds: idx.expireAfterSeconds,
            partialFilterExpression: idx.partialFilterExpression ?? null,
          }));
        } catch {
          indexes = [];
        }
      }
      const opts = (info as any).options || {};
      collections.push({
        name,
        type,
        indexes,
        validator: opts.validator ?? null,
        validationLevel: opts.validationLevel ?? null,
        validationAction: opts.validationAction ?? null,
      });
    }

    return normalizeMongoIntrospection(collections);
  }

  const dbSchema = (await queryExecutor.listSchemas(conn, dbType)) as any;
  return normalizeLiveSqlSchemas(dbSchema, dbType);
}
