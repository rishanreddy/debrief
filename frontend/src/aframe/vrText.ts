/** Wrap by visible characters and explicit newlines, then page by the panel's line budget.
 * Nothing is discarded, including long signal paths and text with no spaces.
 */
export function vrTextPages(value: string): string[] {
  const columns = 48;
  const rows = 12;
  const lines: string[] = [];
  for (const paragraph of value.split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
      const characters = Array.from(word);
      if (line && Array.from(line).length + 1 + characters.length > columns) { lines.push(line); line = ''; }
      while (characters.length > columns) { lines.push(characters.splice(0, columns).join('')); }
      const rest = characters.join('');
      if (rest) line = line ? `${line} ${rest}` : rest;
    }
    lines.push(line);
  }
  const pages: string[] = [];
  for (let index = 0; index < lines.length; index += rows) pages.push(lines.slice(index, index + rows).join('\n'));
  return pages;
}
