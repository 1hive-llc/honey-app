import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const internal = /\b(?:block (?:number|hash)|(?:at|snapshot|observed) block|quote[ds]?|previews?|simulat(?:ion|e|ing)|calldata|selectors?|ABI|checkpoints?|manifests?|raw (?:amounts?|units?)|error codes?|attestations?|court|jurors?|Celeste|Kleros|ConvictionVoting|DecisionVoting|KeeperCore|IdentityRegistry|IdentityStakeRegistry|IdentityArbitrator|AgreementStaking|DisputeKit|[A-Z][A-Z0-9_]*_ROLE)\b/i;

const processButton = /^\s*(?:prepare|review|preview|sign)\s*$/i;
function checkButtonMarkup(source:string) {
  return Array.from(source.matchAll(/<button\b[^>]*>([^<]+)<\/button>/gi), match => match[1] ?? "").filter(label => processButton.test(label));
}

function visibleWords(text:string) {
  const html = text.replace(/<details>\s*<summary>Technical details<\/summary>[\s\S]*?<\/details>/gi, '');
  const labels = Array.from(html.matchAll(/\b(?:aria-label|placeholder|title|alt)="([^"]+)"/gi), match => match[1]);
  return [...labels, html.replace(/<[^>]*>/g, ' ')].join(' ').trim();
}

it('uses member words in the app and keeps technical explanations in collapsed details', () => {
  const directory = 'src/web/app', failures:string[] = [];
  for (const name of readdirSync(directory).filter(file => /\.(?:js|html)$/.test(file))) {
    const source = readFileSync(join(directory,name),'utf8');
    function check(words:string) {
      const match = internal.exec(words);
      if (match) failures.push(name + ' — ' + words.slice(Math.max(match.index-20,0),match.index+55));
    }
    failures.push(...checkButtonMarkup(source));
    if (name.endsWith('.html')) { check(visibleWords(source)); continue; }
    const file = ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
    function visit(node:ts.Node) {
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
        const words = ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(span => '…' + span.literal.text).join('') : node.text;
        const parent = node.parent;
        if (processButton.test(words) && ts.isBinaryExpression(parent) && /button\.textContent$/i.test(parent.left.getText(file))) failures.push(name + ' — ' + words);
        // Comparisons, endpoints, selectors and module paths describe program behavior.
        const comparison = ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].some(kind => kind === parent.operatorToken.kind);
        const path = /^[#./]|^[\w-]+\//.test(words) && !/\s/.test(words);
        const identifier = /^[\w.-]+$/.test(words) && (ts.isArrayLiteralExpression(parent) && ts.isNewExpression(parent.parent) || ts.isImportDeclaration(parent.parent));
        const cssClass = ts.isBinaryExpression(parent) && ts.isPropertyAccessExpression(parent.left) && parent.left.name.text === 'className';
        if (!cssClass && !comparison && !path && !identifier) check(visibleWords(words));
      }
      ts.forEachChild(node,visit);
    }
    visit(file);
  }
  expect(failures).toEqual([]);
});
