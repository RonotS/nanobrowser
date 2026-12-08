// Page comments on the page (Aaron 2026-12-08: a Markup clone inside Bash AI). This script is in no page until the
// worker puts it there (src/extension/comments.ts): into the top frame of a page that has comments, or where the
// person pressed Add comment. `registration: 'runtime'` keeps it out of the manifest, so it adds no permission and
// runs nowhere by itself. The layer it starts: src/ui/comment-layer.ts.
import { defineContentScript } from 'wxt/utils/define-content-script';
import { startCommentLayer } from '@src/ui/comment-layer';

export default defineContentScript({
  matches: ['<all_urls>'],
  registration: 'runtime',
  noScriptStartedPostMessage: true,
  main() {
    startCommentLayer();
  },
});
