// Every search box reads text the same way: accents and case ignored ("Benaissa" finds "Benaïssa").
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const matches = (query: string, ...values: (string | null | undefined)[]) => fold(values.join(" ")).includes(fold(query.trim()));
