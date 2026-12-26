Open to you, over HTTP and HTTPS: {sites}. Every other site is refused at once, to any program and to your
  browser. That looks like “access denied”, a failed TLS handshake, “fetch failed” or `ERR_SSL_PROTOCOL_ERROR`, and does
  not mean that the site is down. Before you go to other sites ask for them, for all that you need in one go:
  `hub ask sites <site> <site> --why "<what for>"`. The answer says how each of them stands: open until your
  container is stopped, with `--for 2h` for two hours, or for good if the admin has chosen that. Nothing else gets out
  of your container, SSH for example, and nothing gets to the machine it runs on or to its network.
- **What runs without you**, the programs of slots, webhooks and tasks, reaches the same sites, and nobody is asked
  when it needs another. So try it before you publish it, and ask for what it needs. Say that it needs the site every
  time: the admin can open one for good. When it fails later, the journal of the hub says which sites were refused.
