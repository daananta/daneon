import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);

function Status() {
  return <p role="status">Ready</p>;
}

it("renders a React component in the DOM", () => {
  render(<Status />);
  expect(screen.getByRole("status").textContent).toBe("Ready");
});
