import type { Course, CourseDiscount } from "./queries";

type Off = Pick<CourseDiscount, "percent" | "amount">;

// What a discount brings a price to, as the database does (0039, private.discounted): a percentage
// is rounded to the unit, a fixed amount never takes the price below 0.
export const discounted = (price: number, off: Off) =>
  off.percent != null ? Math.round((price * (100 - off.percent)) / 100) : Math.max(price - (off.amount ?? 0), 0);

// "−50 %" or "−5 000 DA".
export const offLabel = (off: Off, money: (value: number) => string) => (off.percent != null ? `−${off.percent} %` : `−${money(off.amount ?? 0)}`);

// The prices the office may enroll at: the course price, then each open discount on that course.
export const priceOptions = (course: Course, discounts: CourseDiscount[]) => [
  { price: course.price, discount: null as CourseDiscount | null },
  ...discounts.filter((discount) => discount.course_id === course.id && discount.active)
    .map((discount) => ({ price: discounted(course.price, discount), discount })),
];
