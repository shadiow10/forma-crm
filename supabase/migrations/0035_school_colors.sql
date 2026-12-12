-- A school's own colours (Settings > School colours). Three picked by the director, the app works
-- out every shade from them: "main,accent,background", each #rrggbb in lower case. Null = Classtra's.
-- The strict shape matters: the value ends up in the page's styles, so nothing else may be stored.
-- Who changes it: the director only ("director updates school", 0001), never a frozen school (0016);
-- every member reads it with the rest of the school's row.
alter table schools add column colors text
  check (colors ~ '^#[0-9a-f]{6},#[0-9a-f]{6},#[0-9a-f]{6}$');
grant update (colors) on schools to authenticated;
