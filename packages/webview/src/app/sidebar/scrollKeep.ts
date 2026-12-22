export class ScrollKeeper {
  private height = -1;
  private echo: number | undefined;

  constructor(public top = 0) {}

  scrolled(top: number, height: number): boolean {
    if (this.echo !== undefined && top === this.echo) {
      this.echo = undefined;
      this.height = height;
      return false;
    }
    this.echo = undefined;
    if (height !== this.height) {
      this.height = height;
      return false;
    }
    this.top = top;
    return true;
  }

  restored(after: number, height: number): void {
    this.echo = after;
    this.height = height;
  }
}
