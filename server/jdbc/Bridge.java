// Bridge.java — a tiny JDBC sidecar.
//
// JDBC is a Java API: a Node process cannot load a .jar driver, however much we
// would like it to. So the workbench talks to this instead — one JSON object per
// line in, one out, over stdin/stdout — and the JVM does the part only a JVM
// can do: load an arbitrary JDBC driver and speak to it.
//
// Nothing here names a driver. The jar path and driver class come from the
// request, and each driver is loaded in its own class loader so two drivers can
// never collide. That is what makes the whole JDBC ecosystem reachable.
//
// Protocol:
//   {"op":"test",       "url":..,"user":..,"password":..,"jars":[..],"driverClass":..}
//   {"op":"query",      ...,"sql":"...","maxRows":N}
//   {"op":"introspect", ...}
//   {"op":"info",       ...,"view":"overview|databases|types|functions"}
// Replies: {"ok":true,...} or {"ok":false,"error":"..."}

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.ServiceLoader;

public class Bridge {
  public static void main(String[] args) throws Exception {
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
    PrintWriter out = new PrintWriter(new OutputStreamWriter(System.out, "UTF-8"), true);
    String line;
    while ((line = in.readLine()) != null) {
      if (line.trim().isEmpty()) continue;
      try {
        out.println(handle(new Json(line)));
      } catch (Throwable t) {
        out.println("{\"ok\":false,\"error\":" + Json.str(rootCause(t)) + "}");
      }
    }
  }

  static String rootCause(Throwable t) {
    Throwable c = t;
    while (c.getCause() != null && c.getCause() != c) c = c.getCause();
    String m = c.getMessage();
    return (m == null || m.isEmpty()) ? c.toString() : m;
  }

  // One loader per set of jars, kept for the life of the process. A fresh loader
  // per request would create a SECOND copy of an embedded engine (H2, Derby,
  // HSQLDB) which then fights the first one for the database file lock.
  static final java.util.Map<String, Driver> DRIVERS = new java.util.HashMap<String, Driver>();

  /** Load the driver from the caller's jars, isolated so two drivers cannot clash. */
  static Driver loadDriver(List<String> jars, String driverClass) throws Exception {
    String key = jars.toString() + "|" + (driverClass == null ? "" : driverClass);
    Driver cached = DRIVERS.get(key);
    if (cached != null) return cached;

    List<URL> urls = new ArrayList<URL>();
    for (String j : jars) {
      Path p = Paths.get(j);
      if (!Files.exists(p)) throw new Exception("Driver jar not found: " + j);
      urls.add(p.toUri().toURL());
    }
    URLClassLoader cl = new URLClassLoader(urls.toArray(new URL[0]), Bridge.class.getClassLoader());
    Driver d;
    try {
      if (driverClass != null && !driverClass.isEmpty()) {
        d = (Driver) Class.forName(driverClass, true, cl).getDeclaredConstructor().newInstance();
      } else {
        // No class named: ask the jar itself, via its ServiceLoader registration.
        Driver found = null;
        for (Driver cand : ServiceLoader.load(Driver.class, cl)) { found = cand; break; }
        if (found == null) {
          throw new Exception("No JDBC driver found in the given jar(s) - name the driver class explicitly.");
        }
        d = found;
      }
    } catch (NoClassDefFoundError e) {
      // Most drivers need companion jars (slf4j, protobuf, an auth library).
      // Say which class is missing, because the fix is "add that jar too".
      throw new Exception("The driver needs another jar on the classpath: " + e.getMessage()
          + " - add it to the driver jar list.");
    }
    DRIVERS.put(key, d);
    return d;
  }

  static Connection connect(Json r) throws Exception {
    Driver d = loadDriver(r.list("jars"), r.get("driverClass"));
    Properties props = new Properties();
    if (r.get("user") != null) props.put("user", r.get("user"));
    if (r.get("password") != null) props.put("password", r.get("password"));
    String url = r.get("url");
    if (url == null || url.isEmpty()) throw new Exception("A JDBC URL is required (jdbc:...)");
    Connection c = d.connect(url, props);
    if (c == null) throw new Exception("The driver rejected this URL - check the jdbc: prefix matches the driver.");
    return c;
  }

  static String handle(Json r) throws Exception {
    String op = r.get("op");

    if ("test".equals(op)) {
      Connection c = connect(r);
      try {
        DatabaseMetaData md = c.getMetaData();
        return "{\"ok\":true,\"product\":" + Json.str(md.getDatabaseProductName())
             + ",\"version\":" + Json.str(md.getDatabaseProductVersion())
             + ",\"driver\":" + Json.str(md.getDriverName()) + "}";
      } finally {
        c.close();
      }
    }

    if ("query".equals(op)) {
      int maxRows = r.getInt("maxRows", 5000);
      Connection c = connect(r);
      try {
        PreparedStatement ps = c.prepareStatement(r.get("sql"));
        try {
          boolean hasRs = ps.execute();
          if (!hasRs) {
            return "{\"ok\":true,\"affected\":" + ps.getUpdateCount() + ",\"fields\":[],\"rows\":[]}";
          }
          ResultSet rs = ps.getResultSet();
          return table(rs, maxRows);
        } finally {
          ps.close();
        }
      } finally {
        c.close();
      }
    }

    if ("introspect".equals(op)) {
      Connection c = connect(r);
      try {
        DatabaseMetaData md = c.getMetaData();
        StringBuilder tables = new StringBuilder("[");
        int t = 0;
        ResultSet rs = md.getTables(null, null, "%", new String[] { "TABLE", "VIEW" });
        while (rs.next()) {
          String schema = rs.getString("TABLE_SCHEM");
          String name = rs.getString("TABLE_NAME");
          String type = rs.getString("TABLE_TYPE");
          if (t > 0) tables.append(',');
          tables.append("{\"name\":").append(Json.str(name))
                .append(",\"schema\":").append(Json.str(schema == null ? "default" : schema))
                .append(",\"type\":").append(Json.str("VIEW".equalsIgnoreCase(type) ? "view" : "table"))
                .append(",\"columns\":[");
          int ci = 0;
          ResultSet cs = md.getColumns(null, schema, name, "%");
          while (cs.next()) {
            if (ci > 0) tables.append(',');
            tables.append("{\"name\":").append(Json.str(cs.getString("COLUMN_NAME")))
                  .append(",\"type\":").append(Json.str(cs.getString("TYPE_NAME")))
                  .append(",\"nullable\":").append(cs.getInt("NULLABLE") != 0)
                  .append(",\"default\":").append(Json.str(cs.getString("COLUMN_DEF")))
                  .append('}');
            ci++;
          }
          cs.close();
          tables.append("],\"primaryKey\":[");
          int pi = 0;
          try {
            ResultSet ks = md.getPrimaryKeys(null, schema, name);
            while (ks.next()) {
              if (pi > 0) tables.append(',');
              tables.append(Json.str(ks.getString("COLUMN_NAME")));
              pi++;
            }
            ks.close();
          } catch (Exception ignored) {
            // Not every driver implements getPrimaryKeys; the table still lists.
          }
          tables.append("],\"foreignKeys\":[");
          int fi = 0;
          try {
            // Without this the ERD drew no relationships at all for any JDBC
            // database — tables and keys were read, the lines between them
            // were not. getImportedKeys returns one row per COLUMN, so a
            // composite FK arrives as several rows sharing an FK_NAME and has
            // to be grouped rather than emitted as several one-column FKs.
            ResultSet fs = md.getImportedKeys(null, schema, name);
            String curName = null;
            StringBuilder cols = new StringBuilder();
            StringBuilder rcols = new StringBuilder();
            String refTable = null, refSchema = null;
            while (fs.next()) {
              String fkName = fs.getString("FK_NAME");
              if (fkName == null) fkName = "fk_" + fs.getString("FKCOLUMN_NAME");
              if (curName != null && !fkName.equals(curName)) {
                if (fi > 0) tables.append(',');
                tables.append("{\"name\":").append(Json.str(curName))
                      .append(",\"columns\":[").append(cols)
                      .append("],\"refTable\":").append(Json.str(refTable))
                      .append(",\"refSchema\":").append(Json.str(refSchema))
                      .append(",\"refColumns\":[").append(rcols).append("]}");
                fi++;
                cols.setLength(0); rcols.setLength(0);
              }
              if (cols.length() > 0) cols.append(',');
              if (rcols.length() > 0) rcols.append(',');
              cols.append(Json.str(fs.getString("FKCOLUMN_NAME")));
              rcols.append(Json.str(fs.getString("PKCOLUMN_NAME")));
              refTable = fs.getString("PKTABLE_NAME");
              refSchema = fs.getString("PKTABLE_SCHEM");
              curName = fkName;
            }
            if (curName != null) {
              if (fi > 0) tables.append(',');
              tables.append("{\"name\":").append(Json.str(curName))
                    .append(",\"columns\":[").append(cols)
                    .append("],\"refTable\":").append(Json.str(refTable))
                    .append(",\"refSchema\":").append(Json.str(refSchema))
                    .append(",\"refColumns\":[").append(rcols).append("]}");
            }
            fs.close();
          } catch (Exception ignored) {
            // Not every driver implements getImportedKeys.
          }
          tables.append("],\"indices\":[");
          int ii = 0;
          try {
            ResultSet is = md.getIndexInfo(null, schema, name, false, true);
            String curIdx = null;
            StringBuilder icols = new StringBuilder();
            boolean uniq = false;
            while (is.next()) {
              String idxName = is.getString("INDEX_NAME");
              String col = is.getString("COLUMN_NAME");
              if (idxName == null || col == null) continue; // tableIndexStatistic row
              if (curIdx != null && !idxName.equals(curIdx)) {
                if (ii > 0) tables.append(',');
                tables.append("{\"name\":").append(Json.str(curIdx))
                      .append(",\"unique\":").append(uniq)
                      .append(",\"columns\":[").append(icols).append("]}");
                ii++;
                icols.setLength(0);
              }
              if (icols.length() > 0) icols.append(',');
              icols.append(Json.str(col));
              uniq = !is.getBoolean("NON_UNIQUE");
              curIdx = idxName;
            }
            if (curIdx != null) {
              if (ii > 0) tables.append(',');
              tables.append("{\"name\":").append(Json.str(curIdx))
                    .append(",\"unique\":").append(uniq)
                    .append(",\"columns\":[").append(icols).append("]}");
            }
            is.close();
          } catch (Exception ignored) {
            // getIndexInfo needs table-level privileges on some engines.
          }
          tables.append("]}");
          t++;
        }
        rs.close();
        tables.append(']');
        return "{\"ok\":true,\"tables\":" + tables + "}";
      } finally {
        c.close();
      }
    }

    if ("info".equals(op)) {
      Connection c = connect(r);
      try {
        return info(c, c.getMetaData(), r.get("view"));
      } finally {
        c.close();
      }
    }

    return "{\"ok\":false,\"error\":\"Unknown op\"}";
  }

  /** What a query returned, as JSON. */
  static String table(ResultSet rs, int maxRows) throws Exception {
    ResultSetMetaData m = rs.getMetaData();
    int n = m.getColumnCount();
    StringBuilder fields = new StringBuilder("[");
    for (int i = 1; i <= n; i++) {
      if (i > 1) fields.append(',');
      fields.append(Json.str(m.getColumnLabel(i)));
    }
    fields.append(']');
    StringBuilder rows = new StringBuilder("[");
    int count = 0;
    while (rs.next() && count < maxRows) {
      if (count > 0) rows.append(',');
      rows.append('{');
      for (int i = 1; i <= n; i++) {
        if (i > 1) rows.append(',');
        rows.append(Json.str(m.getColumnLabel(i))).append(':').append(Json.val(rs.getObject(i)));
      }
      rows.append('}');
      count++;
    }
    rows.append(']');
    rs.close();
    return "{\"ok\":true,\"fields\":" + fields + ",\"rows\":" + rows + "}";
  }

  interface Fact { Object get() throws Exception; }

  /** Rows of two columns. A driver that cannot answer one question still answers the others. */
  static class Pairs {
    final StringBuilder rows = new StringBuilder();
    final String first, second;

    Pairs(String first, String second) {
      this.first = first;
      this.second = second;
    }

    void add(String name, Fact fact) {
      Object v;
      try {
        v = fact.get();
      } catch (Throwable t) {   // AbstractMethodError is no Exception
        return;
      }
      if (v == null) return;
      if (rows.length() > 0) rows.append(',');
      rows.append('{').append(Json.str(first)).append(':').append(Json.str(name))
          .append(',').append(Json.str(second)).append(':').append(Json.val(v)).append('}');
    }

    String done() {
      return "{\"ok\":true,\"fields\":[" + Json.str(first) + ',' + Json.str(second) + "],\"rows\":[" + rows + "]}";
    }
  }

  /** What every JDBC driver can tell about its server, without a query of that server's own. */
  static String info(Connection c, DatabaseMetaData md, String view) throws Exception {
    if ("types".equals(view)) return table(md.getTypeInfo(), 5000);

    if ("databases".equals(view)) {
      Pairs p = new Pairs("kind", "name");
      ResultSet cs = md.getCatalogs();
      while (cs.next()) { String name = cs.getString(1); p.add("catalog", () -> name); }
      cs.close();
      ResultSet ss = md.getSchemas();
      while (ss.next()) { String name = ss.getString(1); p.add("schema", () -> name); }
      ss.close();
      return p.done();
    }

    if ("functions".equals(view)) {
      Pairs p = new Pairs("kind", "name");
      String[] kinds = { "text", "number", "date and time", "system" };
      Fact[] lists = { md::getStringFunctions, md::getNumericFunctions, md::getTimeDateFunctions, md::getSystemFunctions };
      for (int i = 0; i < kinds.length; i++) {
        String all = "";
        try { all = String.valueOf(lists[i].get()); } catch (Throwable ignored) { /* not told */ }
        for (String name : all.split(",")) if (!name.trim().isEmpty()) p.add(kinds[i], () -> name.trim());
      }
      return p.done();
    }

    Pairs p = new Pairs("name", "value");
    p.add("product", md::getDatabaseProductName);
    p.add("version", md::getDatabaseProductVersion);
    p.add("driver", md::getDriverName);
    p.add("driver_version", md::getDriverVersion);
    p.add("jdbc_version", () -> md.getJDBCMajorVersion() + "." + md.getJDBCMinorVersion());
    p.add("user", md::getUserName);
    p.add("catalog", c::getCatalog);
    p.add("schema", c::getSchema);
    p.add("read_only", md::isReadOnly);
    p.add("supports_transactions", md::supportsTransactions);
    p.add("max_connections", md::getMaxConnections);
    p.add("max_statement_length", md::getMaxStatementLength);
    p.add("catalog_is_called", md::getCatalogTerm);
    p.add("schema_is_called", md::getSchemaTerm);
    p.add("quote_character", md::getIdentifierQuoteString);
    p.add("own_keywords", md::getSQLKeywords);
    return p.done();
  }

  /** Just enough JSON for this protocol: flat objects in, scalars and arrays out. */
  static class Json {
    private final String raw;

    Json(String raw) {
      this.raw = raw;
    }

    String get(String key) {
      String k = "\"" + key + "\"";
      int i = raw.indexOf(k);
      if (i < 0) return null;
      int c = raw.indexOf(':', i + k.length());
      if (c < 0) return null;
      int p = c + 1;
      while (p < raw.length() && Character.isWhitespace(raw.charAt(p))) p++;
      if (p >= raw.length()) return null;
      if (raw.charAt(p) == 'n') return null;
      if (raw.charAt(p) != '"') {
        int e = p;
        while (e < raw.length() && ",}] ".indexOf(raw.charAt(e)) < 0) e++;
        return raw.substring(p, e);
      }
      StringBuilder sb = new StringBuilder();
      for (int q = p + 1; q < raw.length(); q++) {
        char ch = raw.charAt(q);
        if (ch == '\\') {
          char nx = raw.charAt(++q);
          if (nx == 'n') sb.append('\n');
          else if (nx == 't') sb.append('\t');
          else if (nx == 'r') sb.append('\r');
          else if (nx == 'u') {
            sb.append((char) Integer.parseInt(raw.substring(q + 1, q + 5), 16));
            q += 4;
          } else sb.append(nx);
        } else if (ch == '"') {
          break;
        } else {
          sb.append(ch);
        }
      }
      return sb.toString();
    }

    int getInt(String key, int dflt) {
      String v = get(key);
      try {
        return v == null ? dflt : Integer.parseInt(v.trim());
      } catch (Exception e) {
        return dflt;
      }
    }

    List<String> list(String key) {
      List<String> out = new ArrayList<String>();
      String k = "\"" + key + "\"";
      int i = raw.indexOf(k);
      if (i < 0) return out;
      int open = raw.indexOf('[', i);
      if (open < 0) return out;
      int close = raw.indexOf(']', open);
      if (close < 0) return out;
      String body = raw.substring(open + 1, close);
      boolean inStr = false;
      StringBuilder cur = new StringBuilder();
      for (int q = 0; q < body.length(); q++) {
        char ch = body.charAt(q);
        if (ch == '"' && (q == 0 || body.charAt(q - 1) != '\\')) {
          inStr = !inStr;
          continue;
        }
        if (inStr) {
          if (ch == '\\' && q + 1 < body.length()) {
            cur.append(body.charAt(++q));
            continue;
          }
          cur.append(ch);
        } else if (ch == ',') {
          if (cur.length() > 0) {
            out.add(cur.toString());
            cur.setLength(0);
          }
        }
      }
      if (cur.length() > 0) out.add(cur.toString());
      return out;
    }

    static String str(String s) {
      if (s == null) return "null";
      StringBuilder sb = new StringBuilder("\"");
      for (int i = 0; i < s.length(); i++) {
        char c = s.charAt(i);
        if (c == '"') sb.append("\\\"");
        else if (c == '\\') sb.append("\\\\");
        else if (c == '\n') sb.append("\\n");
        else if (c == '\r') sb.append("\\r");
        else if (c == '\t') sb.append("\\t");
        else if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
        else sb.append(c);
      }
      return sb.append('"').toString();
    }

    /** Numbers and booleans stay native; everything else becomes a string. */
    static String val(Object v) {
      if (v == null) return "null";
      if (v instanceof Number || v instanceof Boolean) return v.toString();
      if (v instanceof byte[]) return str("<" + ((byte[]) v).length + " bytes>");
      return str(v.toString());
    }
  }
}
