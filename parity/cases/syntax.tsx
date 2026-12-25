/** @jsxImportSource npm:preact@10.24.3 */
import render from "npm:preact-render-to-string@6.5.11";
import { show } from "./_show.ts";
function logged(method: any, context: ClassMethodDecoratorContext) {
  return function (this: unknown, ...args: unknown[]) {
    show("call", String(context.name));
    return method.call(this, ...args);
  };
}
class Greeter {
  constructor(private readonly name: string) {}
  @logged
  greet() {
    return `hi ${this.name}`;
  }
}
show("decorator", new Greeter("x").greet());
show("jsx", render(<p class="a">{[1, 2].map((n) => <b>{n}</b>)}</p>));
