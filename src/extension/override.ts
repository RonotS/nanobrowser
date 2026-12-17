// An object with some of its parts replaced: everything else is read from the original, and its methods keep it as their
// `this` (a class with private fields cannot be spread or inherited from).
export function override<T extends object>(target: T, parts: Partial<T>): T {
  return new Proxy(target, {
    get(original, prop) {
      if (Object.prototype.hasOwnProperty.call(parts, prop)) return parts[prop as keyof T];
      const value: unknown = Reflect.get(original, prop, original);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(original) : value;
    },
  });
}
