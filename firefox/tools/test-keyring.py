#!/usr/bin/env python3
"""A keyring in memory for the checks (Linux): the part of the freedesktop
Secret Service that Firefox uses, on whatever bus DBUS_SESSION_BUS_ADDRESS
names. keyring.js starts it on a bus of its own, so a check never writes into
your real keyring and never waits for it to be unlocked."""
from gi.repository import Gio, GLib

ROOT = "/org/freedesktop/secrets"
COLLECTION = ROOT + "/collection/check"
ALIAS = ROOT + "/aliases/default"
XML = """<node>
<interface name="org.freedesktop.Secret.Service">
 <method name="OpenSession"><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="v" direction="out"/><arg type="o" direction="out"/></method>
 <method name="SearchItems"><arg type="a{ss}" direction="in"/><arg type="ao" direction="out"/><arg type="ao" direction="out"/></method>
 <method name="Unlock"><arg type="ao" direction="in"/><arg type="ao" direction="out"/><arg type="o" direction="out"/></method>
 <method name="Lock"><arg type="ao" direction="in"/><arg type="ao" direction="out"/><arg type="o" direction="out"/></method>
 <method name="GetSecrets"><arg type="ao" direction="in"/><arg type="o" direction="in"/><arg type="a{o(oayays)}" direction="out"/></method>
 <method name="ReadAlias"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
 <property name="Collections" type="ao" access="read"/>
</interface>
<interface name="org.freedesktop.Secret.Collection">
 <method name="SearchItems"><arg type="a{ss}" direction="in"/><arg type="ao" direction="out"/></method>
 <method name="CreateItem"><arg type="a{sv}" direction="in"/><arg type="(oayays)" direction="in"/><arg type="b" direction="in"/><arg type="o" direction="out"/><arg type="o" direction="out"/></method>
 <property name="Items" type="ao" access="read"/><property name="Label" type="s" access="read"/><property name="Locked" type="b" access="read"/>
 <property name="Created" type="t" access="read"/><property name="Modified" type="t" access="read"/>
</interface>
<interface name="org.freedesktop.Secret.Item">
 <method name="Delete"><arg type="o" direction="out"/></method>
 <method name="GetSecret"><arg type="o" direction="in"/><arg type="(oayays)" direction="out"/></method>
 <property name="Locked" type="b" access="read"/><property name="Attributes" type="a{ss}" access="read"/><property name="Label" type="s" access="read"/>
 <property name="Created" type="t" access="read"/><property name="Modified" type="t" access="read"/>
</interface>
<interface name="org.freedesktop.Secret.Session"><method name="Close"/></interface>
</node>"""
faces = {i.name.rsplit(".", 1)[1]: i for i in Gio.DBusNodeInfo.new_for_xml(XML).interfaces}
items = {}
count = 0


def find(wanted):
    return [p for p, it in items.items() if all(it["attributes"].get(k) == v for k, v in wanted.items())]


def secret(path, session):
    return (session, b"", items[path]["value"], "text/plain")


def call(bus, sender, path, face, method, args, answer):
    global count
    a = args.unpack()
    kind = face.rsplit(".", 1)[1]
    if method == "OpenSession":
        if a[0] != "plain":
            return answer.return_dbus_error("org.freedesktop.DBus.Error.NotSupported", "plain only")
        count += 1
        session = f"{ROOT}/session/{count}"
        bus.register_object(session, faces["Session"], call, None, None)
        return answer.return_value(GLib.Variant("(vo)", (GLib.Variant("s", ""), session)))
    if method == "SearchItems":
        found = find(a[0])
        return answer.return_value(GLib.Variant("(aoao)", (found, [])) if kind == "Service" else GLib.Variant("(ao)", (found,)))
    if method in ("Unlock", "Lock"):
        return answer.return_value(GLib.Variant("(aoo)", (a[0], "/")))
    if method == "GetSecrets":
        return answer.return_value(GLib.Variant("(a{o(oayays)})", ({p: secret(p, a[1]) for p in a[0] if p in items},)))
    if method == "GetSecret":
        return answer.return_value(GLib.Variant("((oayays))", (secret(path, a[0]),)))
    if method == "ReadAlias":
        return answer.return_value(GLib.Variant("(o)", (COLLECTION if a[0] == "default" else "/",)))
    if method == "CreateItem":
        attributes = a[0].get("org.freedesktop.Secret.Item.Attributes", {})
        same = [p for p in find(attributes) if a[2] and items[p]["attributes"] == attributes]
        if same:
            path = same[0]
        else:
            count += 1
            path = f"{COLLECTION}/{count}"
        items[path] = {"attributes": attributes, "label": a[0].get("org.freedesktop.Secret.Item.Label", ""), "value": bytes(a[1][2]),
                       "id": items[path]["id"] if same else bus.register_object(path, faces["Item"], call, get, None)}
        return answer.return_value(GLib.Variant("(oo)", (path, "/")))
    if method == "Delete":
        bus.unregister_object(items.pop(path)["id"])
        return answer.return_value(GLib.Variant("(o)", ("/",)))
    answer.return_value(None)


def get(bus, sender, path, face, name):
    if name in ("Collections", "Items"):
        return GLib.Variant("ao", [COLLECTION] if name == "Collections" else list(items))
    if name == "Locked":
        return GLib.Variant("b", False)
    if name == "Attributes":
        return GLib.Variant("a{ss}", items[path]["attributes"])
    if name == "Label":
        return GLib.Variant("s", items[path]["label"] if path in items else "Check")
    return GLib.Variant("t", 0)


def acquired(bus, name):
    bus.register_object(ROOT, faces["Service"], call, get, None)
    for path in (COLLECTION, ALIAS):
        bus.register_object(path, faces["Collection"], call, get, None)


loop = GLib.MainLoop()
Gio.bus_own_name(Gio.BusType.SESSION, "org.freedesktop.secrets", Gio.BusNameOwnerFlags.NONE,
                 acquired, lambda *_: print("ready", flush=True), lambda *_: loop.quit())
loop.run()
