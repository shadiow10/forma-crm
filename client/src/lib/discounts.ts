import type { Course, CourseDiscount } from "./queries";

// What a discount brings a price to, rounded like the database (0039, private.discounted).
export const discounted = (price: number, percent: number) => Math.round((price * (100 - percent)) / 100);

// The prices the office may enroll at: the course price, then each open discount on that course.
export const priceOptions = (course: Course, discounts: CourseDiscount[]) => [
  { price: course.price, discount: null as CourseDiscount | null },
  ...discounts.filter((discount) => discount.course_id === course.id && discount.active)
    .map((discount) => ({ price: discounted(course.price, discount.percent), discount })),
];
