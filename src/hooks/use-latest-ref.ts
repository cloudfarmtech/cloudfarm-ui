import * as React from "react";

/**
 * A ref that always holds the latest `value`, for effects that must READ a
 * changing value without re-running when it changes.
 *
 * The write happens in an effect rather than during render, because render must
 * stay pure — React may replay or discard it, and a ref written there can leak
 * from UI that never commits. Ordering still holds for the common case: hooks
 * run in call order, so an effect declared after this one sees the fresh value
 * within the same commit.
 */
export function useLatestRef<T>(value: T): React.RefObject<T> {
  const ref = React.useRef(value);
  React.useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
