import { readdirSync, readFileSync } from "node:fs";
import { posix as path } from "node:path";
import ts from "typescript";

// Ratchet this down as existing cycles are removed.
const MAX_CYCLE_FILES = 0;

function* sourceFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") yield* sourceFiles(file);
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      yield file;
    }
  }
}

const files = new Set(sourceFiles("src"));

function resolveSource(file, specifier) {
  let base;
  if (specifier.startsWith("@/")) base = path.join("src", specifier.slice(2));
  else if (/^\.{1,2}(\/|$)/.test(specifier)) base = path.join(path.dirname(file), specifier);
  else return;

  return [base, base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]
    .find(candidate => files.has(candidate));
}

// Keep side-effect imports, default bindings and mixed value/type lists.
function onlyTypes(bindings) {
  return bindings?.elements?.length > 0 && bindings.elements.every(item => item.isTypeOnly);
}

function dependencies(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const targets = new Set();
  function add(specifier) {
    if (!specifier || !ts.isStringLiteral(specifier)) return;
    const target = resolveSource(file, specifier.text);
    if (target) targets.add(target);
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly || (!clause?.name && onlyTypes(clause?.namedBindings))) return;
      add(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (node.isTypeOnly || onlyTypes(node.exportClause)) return;
      add(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return targets;
}

// Tarjan's algorithm. A singleton is cyclic only when it imports itself.
function findCycles(graph) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const active = new Set();
  const cycles = [];

  function visit(file) {
    index.set(file, index.size);
    low.set(file, index.get(file));
    stack.push(file);
    active.add(file);

    for (const target of graph.get(file)) {
      if (!index.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (active.has(target)) {
        low.set(file, Math.min(low.get(file), index.get(target)));
      }
    }

    if (low.get(file) !== index.get(file)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      component.push(member);
    } while (member !== file);
    if (component.length > 1 || graph.get(file).has(file)) cycles.push(component.sort());
  }

  for (const file of graph.keys()) {
    if (!index.has(file)) visit(file);
  }
  return cycles.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

const graph = new Map(Array.from(files, file => [file, dependencies(file)]));
const cycles = findCycles(graph);
const totalFilesInCycles = cycles.reduce((total, component) => total + component.length, 0);
for (const [i, component] of cycles.entries()) {
  console.log(`SCC #${i + 1} (${component.length})\n  ${component.join("\n  ")}`);
}
console.log(`Scanned ${files.size} files, ${totalFilesInCycles} in cycles (limit ${MAX_CYCLE_FILES}).`);
if (totalFilesInCycles > MAX_CYCLE_FILES) {
  console.error("Import cycle file count exceeds the allowed maximum.");
  process.exitCode = 1;
}
