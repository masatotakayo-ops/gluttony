// Gluttony export script for Ghidra's headless analyzer.
// Usage (postScript): GluttonyExport.java <functions|decompile|strings> <outputJsonPath> [functionName|limit]
//@category Gluttony

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.data.StringDataInstance;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.Function;
import ghidra.program.util.DefinedStringIterator;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

public class GluttonyExport extends GhidraScript {

    @Override
    protected void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length < 2) {
            throw new IllegalArgumentException("usage: GluttonyExport <mode> <out> [arg]");
        }
        String mode = args[0];
        Path out = Path.of(args[1]);
        String extra = args.length > 2 ? args[2] : "";

        StringBuilder sb = new StringBuilder();
        sb.append("{\"program\":").append(q(currentProgram.getName()))
          .append(",\"language\":").append(q(currentProgram.getLanguageID().toString()))
          .append(",\"imageBase\":").append(q(currentProgram.getImageBase().toString()))
          .append(",\"items\":[");

        boolean first = true;
        switch (mode) {
            case "functions": {
                for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
                    if (monitor.isCancelled()) break;
                    if (!first) sb.append(',');
                    first = false;
                    sb.append("{\"name\":").append(q(f.getName()))
                      .append(",\"entry\":").append(q(f.getEntryPoint().toString()))
                      .append(",\"size\":").append(f.getBody().getNumAddresses())
                      .append(",\"external\":").append(f.isExternal())
                      .append(",\"signature\":").append(q(f.getSignature().getPrototypeString()))
                      .append('}');
                }
                break;
            }
            case "decompile": {
                int limit = 25;
                String only = null;
                if (!extra.isEmpty()) {
                    try { limit = Integer.parseInt(extra); } catch (NumberFormatException e) { only = extra; }
                }
                DecompInterface ifc = new DecompInterface();
                ifc.openProgram(currentProgram);
                int n = 0;
                for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
                    if (monitor.isCancelled() || f.isExternal() || f.isThunk()) continue;
                    if (only != null && !f.getName().equals(only)
                            && !normAddr(f.getEntryPoint().toString()).equals(normAddr(only))) continue;
                    if (only == null && n >= limit) break;
                    DecompileResults r = ifc.decompileFunction(f, 60, monitor);
                    String c = r.decompileCompleted() ? r.getDecompiledFunction().getC() : null;
                    if (!first) sb.append(',');
                    first = false;
                    sb.append("{\"name\":").append(q(f.getName()))
                      .append(",\"entry\":").append(q(f.getEntryPoint().toString()))
                      .append(",\"c\":").append(c == null ? "null" : q(c))
                      .append(",\"error\":").append(c == null ? q(r.getErrorMessage()) : "null")
                      .append('}');
                    n++;
                }
                ifc.dispose();
                break;
            }
            case "strings": {
                int min = extra.isEmpty() ? 4 : Integer.parseInt(extra);
                for (Data d : DefinedStringIterator.forProgram(currentProgram)) {
                    if (monitor.isCancelled()) break;
                    String s = StringDataInstance.getStringDataInstance(d).getStringValue();
                    if (s == null || s.length() < min) continue;
                    if (!first) sb.append(',');
                    first = false;
                    sb.append("{\"address\":").append(q(d.getAddress().toString()))
                      .append(",\"value\":").append(q(s)).append('}');
                }
                break;
            }
            default:
                throw new IllegalArgumentException("unknown mode: " + mode);
        }
        sb.append("]}");
        Files.writeString(out, sb.toString(), StandardCharsets.UTF_8);
    }

    /** "0x00106d30", "00106d30" and "106d30" all compare equal. */
    private static String normAddr(String s) {
        String a = s.toLowerCase();
        if (a.startsWith("0x")) a = a.substring(2);
        a = a.replaceFirst("^0+(?=.)", "");
        return a;
    }

    private static String q(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            switch (ch) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
                    else b.append(ch);
            }
        }
        return b.append('"').toString();
    }
}
