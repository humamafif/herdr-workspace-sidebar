// The Git tab, laid out like VS Code's Source Control view.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { spaces } from "herdr";
import { fileAppearance } from "./appearance.js";
import { diffTarget } from "./diff-view.js";

const GROUPS = [["merge", "Merge Changes"], ["staged", "Staged Changes"], ["changes", "Changes"]];
const LETTER_COLORS = { M: "ansi3", T: "ansi3", A: "ansi2", U: "ansi2", D: "ansi1", "!": "ansi5" };
const LETTER_NAMES = { M: "Modified", T: "Type changed", A: "Added", U: "Untracked", D: "Deleted", "!": "Conflict" };

function action(id, icon, tip, t, onClick) {
  return div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
    .text_color(t.muted).hover(s => s.bg(t.foreground + "1c").text_color(t.foreground)).tooltip(tip)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(`mods/vscode-sidebar/icons/ui-${icon}.svg`).size(13));
}

function hoverable(el, view, key) {
  return el.on_hover((inside, cx) => {
    if (inside) view.scmHover = key;
    else if (view.scmHover === key) view.scmHover = null;
    else return;
    cx.notify();
  });
}

function groupHeader(view, section, label, files, t) {
  const closed = view.scmClosed.has(section), key = `group:${section}`;
  return hoverable(h_flex().id(`scm-${section}`), view, key).h(26).flex_none().px(4).gap(4).items_center().rounded(3).cursor_pointer()
    .hover(s => s.bg(t.foreground + "10"))
    .on_click((_e, cx) => {
      if (closed) view.scmClosed.delete(section); else view.scmClosed.add(section);
      cx.notify();
    })
    .child(svg(`mods/vscode-sidebar/chevron-${closed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
    .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().child(label))
    .when(view.scmHover === key, el => el
      .when(section === "changes", el => el.child(action("scm-discard-all", "discard", "Discard all changes", t, cx => view.askDiscard(files, cx))))
      .child(section === "staged"
        ? action("scm-unstage-all", "unstage", "Unstage all changes", t, cx => view.unstage(files, cx))
        : action(`scm-stage-all-${section}`, "stage", "Stage all changes", t, cx => view.stage(files, cx))))
    .child(div().flex_none().min_w(18).px(5).py(1).rounded(8).bg(t.accent + "26").text_center().text_size(10).text_color(t.accent).child(String(files.length)));
}

function fileRow(view, file, target, t) {
  const key = `${file.section}:${file.path}`, color = t[LETTER_COLORS[file.letter]] ?? t.foreground;
  const parts = file.path.split("/"), name = parts.pop();
  const active = target?.repo === view.selectedRepo && target.path === file.path && target.section === file.section;
  return hoverable(h_flex().id(`gf-${key}`), view, key).h(26).flex_none().pl(20).pr(6).gap(6).items_center().rounded(3).cursor_pointer()
    .when(active, el => el.bg(t.accent + "22"))
    .hover(s => s.bg(active ? t.accent + "2a" : t.foreground + "14"))
    .on_click((_e, cx) => view.openDiff(file, cx))
    .child(image(`mods/vscode-sidebar/icons/${fileAppearance(file.path).icon}.svg`).size(15).flex_none())
    .child(h_flex().flex_1().min_w(0).gap(6).items_center().overflow_hidden()
      .child(div().flex_none().max_w(220).truncate().text_color(color).when(file.letter === "D", el => el.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(parts.join("/"))))
    .when(view.scmHover === key, el => el
      .when(file.letter !== "D", el => el.child(action(`go-${key}`, "open-file", "Open file", t, cx => view.openChangedFile(file, cx))))
      .when(file.section === "changes", el => el.child(action(`gd-${key}`, "discard", "Discard changes", t, cx => view.askDiscard([file], cx))))
      .child(file.section === "staged"
        ? action(`gu-${key}`, "unstage", "Unstage changes", t, cx => view.unstage([file], cx))
        : action(`gs-${key}`, "stage", "Stage changes", t, cx => view.stage([file], cx))))
    .child(div().id(`gl-${key}`).w(14).flex_none().text_center().text_size(11).text_color(color).tooltip(LETTER_NAMES[file.letter] ?? "Changed").child(file.letter));
}

function confirmBar(id, text, label, t, onYes, onNo, danger) {
  const color = danger ? t.ansi1 : t.accent;
  const button = (name, text, bg, onClick) => div().id(`${id}-${name}`).flex_none().px(8).py(3).rounded(4).cursor_pointer().text_size(11).bg(bg)
    .on_click((_e, cx) => onClick(cx)).child(text);
  return v_flex().flex_none().mx(8).mt(6).p(8).gap(6).rounded(6).bg(color + "18").border(1).border_color(color)
    .child(div().text_size(11).child(text))
    .child(h_flex().gap(6).child(button("yes", label, color + "38", onYes)).child(button("no", "Cancel", t.foreground + "12", onNo)));
}

function discardText(files) {
  const fresh = files.filter(f => f.letter === "U").length;
  if (files.length === 1) {
    const name = files[0].path.split("/").pop();
    return fresh ? `Delete untracked file "${name}"? This can't be undone.` : `Discard changes in "${name}"? This can't be undone.`;
  }
  return `Discard changes in ${files.length} files?${fresh ? ` ${fresh} untracked will be deleted.` : ""} This can't be undone.`;
}

export function renderScm(view, t) {
  const groups = view.repoStatus?.groups ?? { merge: [], staged: [], changes: [] };
  const total = groups.merge.length + groups.staged.length + groups.changes.length;
  const target = diffTarget(spaces().find(s => s.active)?.id);
  const ready = Boolean(view.commitMessage.trim()) && total > 0 && !groups.merge.length && !view.committing;

  return v_flex().flex_1().min_h(0)
    .child(v_flex().flex_none().p(8).gap(6)
      .child(div().id("scm-message").h(30).px(8).flex().items_center().rounded(4).bg(t.foreground + "0c").border(1).border_color(t.border)
        .child(Input.new(view.commitInput).h_full().text_size(12).text_color(t.foreground)))
      .child(h_flex().id("scm-commit").h(28).gap(6).items_center().justify_center().rounded(4).text_size(12)
        .bg(ready ? t.accent : t.foreground + "10").text_color(ready ? t.accent_foreground : t.dim)
        .when(ready, el => el.cursor_pointer().hover(s => s.bg(t.accent + "d8")))
        .on_click((_e, cx) => view.commit(cx))
        .child(svg("mods/vscode-sidebar/icons/ui-check.svg").size(13))
        .child(view.committing ? "Committing…" : groups.merge.length ? "Resolve conflicts first" : "Commit")))
    .when(view.confirmCommitAll, el => el.child(confirmBar("commit-all", "Nothing is staged. Stage all changes and commit them?", "Stage all and commit", t,
      cx => view.commit(cx, true), cx => { view.confirmCommitAll = false; cx.notify(); }, false)))
    .when(Boolean(view.confirmDiscard), el => el.child(confirmBar("discard", discardText(view.confirmDiscard.files), "Discard", t,
      cx => view.discard(cx), cx => { view.confirmDiscard = null; cx.notify(); }, true)))
    .child(v_flex().id("git-files").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6)
      .when(!total, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(view.repoStatus ? "Working tree clean." : "Loading changes…")))
      .children(GROUPS.flatMap(([section, label]) => {
        const files = groups[section];
        if (!files.length) return [];
        return [groupHeader(view, section, label, files, t), ...(view.scmClosed.has(section) ? [] : files.map(file => fileRow(view, file, target, t)))];
      }))
      .when(Boolean(view.repoStatus?.limited), el => el.child(div().p(8).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files"))));
}
