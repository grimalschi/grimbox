// Text that comes in pieces, taken apart into its lines. Of a line that has not ended the pieces are kept as
// they are, so that a long one costs no more than its length.
export class Lines {
  private pieces: string[] = [];
  // How long the line is that has not ended.
  length = 0;

  // The lines that end in this piece.
  add(text: string): string[] {
    const lines: string[] = [];
    let from = 0;
    for (let at; (at = text.indexOf('\n', from)) >= 0; from = at + 1) lines.push(this.end(text.slice(from, at)));
    if (from < text.length) {
      this.pieces.push(text.slice(from));
      this.length += text.length - from;
    }
    return lines;
  }

  // Ends the line, and returns it.
  end(more = ''): string {
    const line = this.pieces.join('') + more;
    this.pieces = [];
    this.length = 0;
    return line;
  }
}
