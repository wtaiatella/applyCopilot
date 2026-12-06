import { jobRetentionDaysSchema } from "@/lib/validation/adminSchemas";

const MESSAGE = "Retention must be a whole number of days between 1 and 365";

describe("jobRetentionDaysSchema", () => {
  it.each([[1, 1], [365, 365], [45, 45], ["45", 45], [" 45 ", 45]])("accepts %p", (input, out) => {
    const r = jobRetentionDaysSchema.safeParse(input);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toBe(out);
  });

  it.each([[0], [366], [1.5], ["abc"], ["1.5"], [""], [null], [undefined]])(
    "rejects %p with the standard message",
    (input) => {
      const r = jobRetentionDaysSchema.safeParse(input);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0].message).toBe(MESSAGE);
    },
  );
});
