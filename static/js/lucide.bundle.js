/**
 * Paperdana lucide 번들 (자동 생성 — 직접 편집 금지)
 * 생성: scripts/build_icons.py  /  원본: static/js/lucide.js (lucide v1.55.0)
 * 포함 아이콘 210개: activity, app-window, archive, arrow-down, arrow-down-narrow-wide, arrow-left, arrow-left-right, arrow-right, arrow-up, atom, badge-check, bell, blocks, bold, bolt, book, book-marked, book-open, book-open-text, book-text, bookmark, bookmark-check, bookmark-off, bookmark-plus, briefcase, bug, check, chevron-down, chevron-first, chevron-last, chevron-left, chevron-right, chevron-up, circle, circle-alert, circle-check, circle-ellipsis, circle-plus, circle-question-mark, circle-x, clipboard-paste, clipboard-type, clock-3, code, compass, copy, cpu, crown, database, download, ellipsis, ellipsis-vertical, external-link, eye, eye-off, feather, file, file-down, file-output, file-plus-corner, file-search, file-text, file-up, files, flame, flask-conical, folder, folder-archive, folder-check, folder-clock, folder-input, folder-open, folder-output, folder-plus, folder-search, folder-sync, folder-tree, folder-x, folders, footprints, funnel, gem, graduation-cap, hard-drive, heading-1, heading-2, heading-3, heart, highlighter, history, hourglass, house, image, image-off, inbox, info, italic, key-round, keyboard, landmark, layers, layout-grid, library, library-big, lightbulb, link, list, list-chevrons-down-up, list-chevrons-up-down, list-ordered, loader-circle, lock, log-out, mail, map-pin, maximize-2, merge, message-circle-question-mark, message-square-more, microscope, minus, monitor, monitor-smartphone, moon, mop-sparkles, move-horizontal, move-vertical, network, newspaper, notebook-text, notepad-text, origami, package-check, package-open, palette, panel-bottom, panel-left, panel-right-dashed, paperclip, pen-tool, pencil, pickaxe, pin, pin-off, plus, quote, refresh-ccw, refresh-cw, rocket, rotate-ccw, rotate-cw, route, save-pen, scale, scan, scissors, scroll, search, search-alert, search-check, search-x, send, settings, sheet, shelving-unit, sliders-horizontal, smartphone, sparkle, sparkles, square, square-activity, square-chevron-down, square-chevron-right, square-chevron-up, square-dashed-plus, square-dashed-x-corner, square-library, square-menu, square-pen, square-plus, square-square, stamp, star, star-check, star-plus, strikethrough, summary, sun, table, table-properties, tablet, tag, tag-plus, tags, text-search, text-select, trash-2, triangle-alert, trophy, underline, undo-2, unlink, unplug, upload, user-round, user-round-star, wallpaper, wrench, x, zap
 */
/**
 * @license lucide v1.55.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */

(function (global, factory) {
    typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :
        typeof define === 'function' && define.amd ? define(['exports'], factory) :
            (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.lucide = {}));
})(this, (function (exports) {
    'use strict';

    const defaultAttributes = {
        xmlns: "http://www.w3.org/2000/svg",
        width: 24,
        height: 24,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 2,
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
    };

    const createSVGElement = ([tag, attrs, children]) => {
        const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
        Object.keys(attrs).forEach((name) => {
            element.setAttribute(name, String(attrs[name]));
        });
        if (children?.length) {
            children.forEach((child) => {
                const childElement = createSVGElement(child);
                element.appendChild(childElement);
            });
        }
        return element;
    };
    const createElement = (iconNode, customAttrs = {}) => {
        const tag = "svg";
        const attrs = {
            ...defaultAttributes,
            ...customAttrs
        };
        return createSVGElement([tag, attrs, iconNode]);
    };

    const mergeClasses = (...classes) => classes.filter((className, index, array) => {
        return Boolean(className) && className.trim() !== "" && array.indexOf(className) === index;
    }).join(" ").trim();

    const hasA11yProp = (props) => {
        for (const prop in props) {
            if (prop.startsWith("aria-") || prop === "role" || prop === "title") {
                return true;
            }
        }
        return false;
    };

    const toCamelCase = (string) => {
        let out = "";
        let upperNext = false;
        for (const ch of string) {
            if (ch === "-" || ch === "_" || ch <= " ") {
                upperNext = out.length > 0;
                continue;
            }
            if (out.length === 0) {
                out += ch.toLowerCase();
            } else {
                out += upperNext ? ch.toUpperCase() : ch;
            }
            upperNext = false;
        }
        return out;
    };

    const toPascalCase = (string) => {
        const camelCase = toCamelCase(string);
        return camelCase.charAt(0).toUpperCase() + camelCase.slice(1);
    };

    const getAttrs = (element) => Array.from(element.attributes).reduce((attrs, attr) => {
        attrs[attr.name] = attr.value;
        return attrs;
    }, {});
    const getClassNames = (attrs) => {
        if (typeof attrs === "string") return attrs;
        if (!attrs || !attrs.class) return "";
        if (attrs.class && typeof attrs.class === "string") {
            return attrs.class.split(" ");
        }
        if (attrs.class && Array.isArray(attrs.class)) {
            return attrs.class;
        }
        return "";
    };
    const replaceElement = (element, { nameAttr, icons, attrs }) => {
        const iconName = element.getAttribute(nameAttr);
        if (iconName == null) return;
        const ComponentName = toPascalCase(iconName);
        const iconNode = icons[ComponentName];
        if (!iconNode) {
            return console.warn(
                `${element.outerHTML} icon name was not found in the provided icons object.`
            );
        }
        const elementAttrs = getAttrs(element);
        const ariaProps = hasA11yProp(elementAttrs) ? {} : { "aria-hidden": "true" };
        const iconAttrs = {
            ...defaultAttributes,
            "data-lucide": iconName,
            ...ariaProps,
            ...attrs,
            ...elementAttrs
        };
        const elementClassNames = getClassNames(elementAttrs);
        const className = getClassNames(attrs);
        const classNames = mergeClasses(
            "lucide",
            `lucide-${iconName}`,
            ...elementClassNames,
            ...className
        );
        if (classNames) {
            Object.assign(iconAttrs, {
                class: classNames
            });
        }
        const svgElement = createElement(iconNode, iconAttrs);
        return element.parentNode?.replaceChild(svgElement, element);
    };

    const Activity = [
        [
            "path",
            {
                d: "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"
            }
        ]
    ];

    const AppWindow = [
        ["rect", { x: "2", y: "4", width: "20", height: "16", rx: "2" }],
        ["path", { d: "M10 4v4" }],
        ["path", { d: "M2 8h20" }],
        ["path", { d: "M6 4v4" }]
    ];

    const Archive = [
        ["rect", { width: "20", height: "5", x: "2", y: "3", rx: "1" }],
        ["path", { d: "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" }],
        ["path", { d: "M10 12h4" }]
    ];

    const ArrowDown = [
        ["path", { d: "M12 5v14" }],
        ["path", { d: "m19 12-7 7-7-7" }]
    ];

    const ArrowDownNarrowWide = [
        ["path", { d: "m3 16 4 4 4-4" }],
        ["path", { d: "M7 20V4" }],
        ["path", { d: "M11 4h4" }],
        ["path", { d: "M11 8h7" }],
        ["path", { d: "M11 12h10" }]
    ];

    const ArrowLeft = [
        ["path", { d: "m12 19-7-7 7-7" }],
        ["path", { d: "M19 12H5" }]
    ];

    const ArrowLeftRight = [
        ["path", { d: "M8 3 4 7l4 4" }],
        ["path", { d: "M4 7h16" }],
        ["path", { d: "m16 21 4-4-4-4" }],
        ["path", { d: "M20 17H4" }]
    ];

    const ArrowRight = [
        ["path", { d: "M5 12h14" }],
        ["path", { d: "m12 5 7 7-7 7" }]
    ];

    const ArrowUp = [
        ["path", { d: "m5 12 7-7 7 7" }],
        ["path", { d: "M12 19V5" }]
    ];

    const Atom = [
        ["circle", { cx: "12", cy: "12", r: "1" }],
        [
            "path",
            {
                d: "M20.2 20.2c2.04-2.03.02-7.36-4.5-11.9-4.54-4.52-9.87-6.54-11.9-4.5-2.04 2.03-.02 7.36 4.5 11.9 4.54 4.52 9.87 6.54 11.9 4.5Z"
            }
        ],
        [
            "path",
            {
                d: "M15.7 15.7c4.52-4.54 6.54-9.87 4.5-11.9-2.03-2.04-7.36-.02-11.9 4.5-4.52 4.54-6.54 9.87-4.5 11.9 2.03 2.04 7.36.02 11.9-4.5Z"
            }
        ]
    ];

    const BadgeCheck = [
        [
            "path",
            {
                d: "M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"
            }
        ],
        ["path", { d: "m16 9-5.5 5.5L8 12" }]
    ];

    const Bell = [
        ["path", { d: "M10.268 21a2 2 0 0 0 3.464 0" }],
        [
            "path",
            {
                d: "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"
            }
        ]
    ];

    const Blocks = [
        [
            "path",
            {
                d: "M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2"
            }
        ],
        ["rect", { x: "14", y: "2", width: "8", height: "8", rx: "1" }]
    ];

    const Bold = [
        ["path", { d: "M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" }]
    ];

    const Bolt = [
        [
            "path",
            {
                d: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"
            }
        ],
        ["circle", { cx: "12", cy: "12", r: "4" }]
    ];

    const Book = [
        [
            "path",
            { d: "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" }
        ]
    ];

    const BookBookmark = [
        [
            "path",
            {
                d: "M10 2v7.751a.25.25 0 00.407.195l2.28-1.834a.5.5 0 01.627 0l2.28 1.834A.25.25 0 0016 9.751V2"
            }
        ],
        [
            "path",
            { d: "M4 19.5v-15A2.5 2.5 0 016.5 2H19a1 1 0 011 1v18a1 1 0 01-1 1H6.5a1 1 0 010-5H20" }
        ]
    ];

    const BookOpen = [
        ["path", { d: "M12 5v16" }],
        [
            "path",
            {
                d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"
            }
        ]
    ];

    const BookOpenText = [
        ["path", { d: "M12 5v16" }],
        ["path", { d: "M16 13h2" }],
        ["path", { d: "M16 9h2" }],
        [
            "path",
            {
                d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"
            }
        ],
        ["path", { d: "M6 13h2" }],
        ["path", { d: "M6 9h2" }]
    ];

    const BookText = [
        [
            "path",
            { d: "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" }
        ],
        ["path", { d: "M8 11h8" }],
        ["path", { d: "M8 7h6" }]
    ];

    const Bookmark = [
        [
            "path",
            {
                d: "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"
            }
        ]
    ];

    const BookmarkCheck = [
        [
            "path",
            {
                d: "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"
            }
        ],
        ["path", { d: "m9 10 2 2 4-4" }]
    ];

    const BookmarkOff = [
        [
            "path",
            {
                d: "M19 19v1a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5"
            }
        ],
        ["path", { d: "m2 2 20 20" }],
        ["path", { d: "M8.656 3H17a2 2 0 0 1 2 2v8.344" }]
    ];

    const BookmarkPlus = [
        ["path", { d: "M12 7v6" }],
        ["path", { d: "M15 10H9" }],
        [
            "path",
            {
                d: "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"
            }
        ]
    ];

    const Briefcase = [
        ["path", { d: "M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" }],
        ["rect", { width: "20", height: "14", x: "2", y: "6", rx: "2" }]
    ];

    const Bug = [
        ["path", { d: "M12 20v-9" }],
        ["path", { d: "M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z" }],
        ["path", { d: "M14.12 3.88 16 2" }],
        ["path", { d: "M21 21a4 4 0 0 0-3.81-4" }],
        ["path", { d: "M21 5a4 4 0 0 1-3.55 3.97" }],
        ["path", { d: "M22 13h-4" }],
        ["path", { d: "M3 21a4 4 0 0 1 3.81-4" }],
        ["path", { d: "M3 5a4 4 0 0 0 3.55 3.97" }],
        ["path", { d: "M6 13H2" }],
        ["path", { d: "m8 2 1.88 1.88" }],
        ["path", { d: "M9 7.13V6a3 3 0 1 1 6 0v1.13" }]
    ];

    const Check = [["path", { d: "M20 6 9 17l-5-5" }]];

    const ChevronDown = [["path", { d: "m6 9 6 6 6-6" }]];

    const ChevronFirst = [
        ["path", { d: "m17 18-6-6 6-6" }],
        ["path", { d: "M7 6v12" }]
    ];

    const ChevronLast = [
        ["path", { d: "m7 18 6-6-6-6" }],
        ["path", { d: "M17 6v12" }]
    ];

    const ChevronLeft = [["path", { d: "m15 18-6-6 6-6" }]];

    const ChevronRight = [["path", { d: "m9 18 6-6-6-6" }]];

    const ChevronUp = [["path", { d: "m18 15-6-6-6 6" }]];

    const Circle = [["circle", { cx: "12", cy: "12", r: "10" }]];

    const CircleAlert = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["line", { x1: "12", x2: "12", y1: "8", y2: "12" }],
        ["line", { x1: "12", x2: "12.01", y1: "16", y2: "16" }]
    ];

    const CircleCheck = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "m16 9-5.5 5.5L8 12" }]
    ];

    const CircleEllipsis = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "M17 12h.01" }],
        ["path", { d: "M12 12h.01" }],
        ["path", { d: "M7 12h.01" }]
    ];

    const CirclePlus = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "M8 12h8" }],
        ["path", { d: "M12 8v8" }]
    ];

    const CircleQuestionMark = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
        ["path", { d: "M12 17h.01" }]
    ];

    const CircleX = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "m15 9-6 6" }],
        ["path", { d: "m9 9 6 6" }]
    ];

    const ClipboardPaste = [
        ["path", { d: "M11 14h10" }],
        ["path", { d: "M16 4h2a2 2 0 0 1 2 2v1.344" }],
        ["path", { d: "m17 18 4-4-4-4" }],
        ["path", { d: "M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113" }],
        ["rect", { x: "8", y: "2", width: "8", height: "4", rx: "1" }]
    ];

    const ClipboardType = [
        ["rect", { width: "8", height: "4", x: "8", y: "2", rx: "1", ry: "1" }],
        ["path", { d: "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" }],
        ["path", { d: "M9 12v-1h6v1" }],
        ["path", { d: "M11 17h2" }],
        ["path", { d: "M12 11v6" }]
    ];

    const Clock3 = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "M12 6v6h4" }]
    ];

    const Code = [
        ["path", { d: "m16 18 6-6-6-6" }],
        ["path", { d: "m8 6-6 6 6 6" }]
    ];

    const Compass = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        [
            "path",
            {
                d: "m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"
            }
        ]
    ];

    const Copy = [
        ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
        ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }]
    ];

    const Cpu = [
        ["path", { d: "M12 20v2" }],
        ["path", { d: "M12 2v2" }],
        ["path", { d: "M17 20v2" }],
        ["path", { d: "M17 2v2" }],
        ["path", { d: "M2 12h2" }],
        ["path", { d: "M2 17h2" }],
        ["path", { d: "M2 7h2" }],
        ["path", { d: "M20 12h2" }],
        ["path", { d: "M20 17h2" }],
        ["path", { d: "M20 7h2" }],
        ["path", { d: "M7 20v2" }],
        ["path", { d: "M7 2v2" }],
        ["rect", { x: "4", y: "4", width: "16", height: "16", rx: "2" }],
        ["rect", { x: "8", y: "8", width: "8", height: "8", rx: "1" }]
    ];

    const Crown = [
        [
            "path",
            {
                d: "M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"
            }
        ],
        ["path", { d: "M5 21h14" }]
    ];

    const Database = [
        ["ellipse", { cx: "12", cy: "5", rx: "9", ry: "3" }],
        ["path", { d: "M3 5V19A9 3 0 0 0 21 19V5" }],
        ["path", { d: "M3 12A9 3 0 0 0 21 12" }]
    ];

    const Download = [
        ["path", { d: "M12 15V3" }],
        ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
        ["path", { d: "m7 10 5 5 5-5" }]
    ];

    const Ellipsis = [
        ["circle", { cx: "12", cy: "12", r: "1" }],
        ["circle", { cx: "19", cy: "12", r: "1" }],
        ["circle", { cx: "5", cy: "12", r: "1" }]
    ];

    const EllipsisVertical = [
        ["circle", { cx: "12", cy: "12", r: "1" }],
        ["circle", { cx: "12", cy: "5", r: "1" }],
        ["circle", { cx: "12", cy: "19", r: "1" }]
    ];

    const ExternalLink = [
        ["path", { d: "M15 3h6v6" }],
        ["path", { d: "M10 14 21 3" }],
        ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }]
    ];

    const Eye = [
        [
            "path",
            {
                d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"
            }
        ],
        ["circle", { cx: "12", cy: "12", r: "3" }]
    ];

    const EyeOff = [
        [
            "path",
            {
                d: "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"
            }
        ],
        ["path", { d: "M14.084 14.158a3 3 0 0 1-4.242-4.242" }],
        [
            "path",
            {
                d: "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"
            }
        ],
        ["path", { d: "m2 2 20 20" }]
    ];

    const Feather = [
        [
            "path",
            {
                d: "M14.086 18.412A2 2 0 0112.67 19H5v-7.672a2 2 0 01.586-1.414L11.75 3.75a6 6 0 118.49 8.49z"
            }
        ],
        ["path", { d: "M16 8 2 22" }],
        ["path", { d: "M17.488 15H9" }]
    ];

    const File = [
        [
            "path",
            {
                d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }]
    ];

    const FileDown = [
        [
            "path",
            {
                d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ["path", { d: "M12 18v-6" }],
        ["path", { d: "m9 15 3 3 3-3" }]
    ];

    const FileOutput = [
        [
            "path",
            {
                d: "M4.226 20.925A2 2 0 0 0 6 22h12a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v3.127"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ["path", { d: "m5 11-3 3" }],
        ["path", { d: "m5 17-3-3h10" }]
    ];

    const FilePlusCorner = [
        [
            "path",
            {
                d: "M11.35 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v5.35"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ["path", { d: "M14 19h6" }],
        ["path", { d: "M17 16v6" }]
    ];

    const FileSearch = [
        [
            "path",
            {
                d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ["circle", { cx: "11.5", cy: "14.5", r: "2.5" }],
        ["path", { d: "M13.3 16.3 15 18" }]
    ];

    const FileText = [
        [
            "path",
            {
                d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ["path", { d: "M10 9H8" }],
        ["path", { d: "M16 13H8" }],
        ["path", { d: "M16 17H8" }]
    ];

    const FileUp = [
        [
            "path",
            {
                d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
            }
        ],
        ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ["path", { d: "M12 12v6" }],
        ["path", { d: "m15 15-3-3-3 3" }]
    ];

    const Files = [
        ["path", { d: "M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8" }],
        ["path", { d: "M16.706 2.706A2.4 2.4 0 0 0 15 2v5a1 1 0 0 0 1 1h5a2.4 2.4 0 0 0-.706-1.706z" }],
        ["path", { d: "M5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1" }]
    ];

    const Flame = [
        [
            "path",
            {
                d: "M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4"
            }
        ]
    ];

    const FlaskConical = [
        [
            "path",
            {
                d: "M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"
            }
        ],
        ["path", { d: "M6.453 15h11.094" }],
        ["path", { d: "M8.5 2h7" }]
    ];

    const Folder = [
        [
            "path",
            {
                d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
            }
        ]
    ];

    const FolderArchive = [
        ["circle", { cx: "15", cy: "19", r: "2" }],
        [
            "path",
            {
                d: "M20.9 19.8A2 2 0 0 0 22 18V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h5.1"
            }
        ],
        ["path", { d: "M15 11v-1" }],
        ["path", { d: "M15 17v-2" }]
    ];

    const FolderCheck = [
        [
            "path",
            {
                d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
            }
        ],
        ["path", { d: "m9 13 2 2 4-4" }]
    ];

    const FolderClock = [
        ["path", { d: "M16 14v2.2l1.6 1" }],
        [
            "path",
            {
                d: "M7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2"
            }
        ],
        ["circle", { cx: "16", cy: "16", r: "6" }]
    ];

    const FolderInput = [
        [
            "path",
            {
                d: "M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"
            }
        ],
        ["path", { d: "M2 13h10" }],
        ["path", { d: "m9 16 3-3-3-3" }]
    ];

    const FolderOpen = [
        [
            "path",
            {
                d: "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
            }
        ]
    ];

    const FolderOutput = [
        [
            "path",
            {
                d: "M2 7.5V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-1.5"
            }
        ],
        ["path", { d: "M2 13h10" }],
        ["path", { d: "m5 10-3 3 3 3" }]
    ];

    const FolderPlus = [
        ["path", { d: "M12 10v6" }],
        ["path", { d: "M9 13h6" }],
        [
            "path",
            {
                d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
            }
        ]
    ];

    const FolderSearch = [
        [
            "path",
            {
                d: "M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1"
            }
        ],
        ["path", { d: "m21 21-1.9-1.9" }],
        ["circle", { cx: "17", cy: "17", r: "3" }]
    ];

    const FolderSync = [
        [
            "path",
            {
                d: "M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v.5"
            }
        ],
        ["path", { d: "M12 10v4h4" }],
        ["path", { d: "m12 14 1.535-1.605a5 5 0 0 1 8 1.5" }],
        ["path", { d: "M22 22v-4h-4" }],
        ["path", { d: "m22 18-1.535 1.605a5 5 0 0 1-8-1.5" }]
    ];

    const FolderTree = [
        [
            "path",
            {
                d: "M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z"
            }
        ],
        [
            "path",
            {
                d: "M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z"
            }
        ],
        ["path", { d: "M3 5a2 2 0 0 0 2 2h3" }],
        ["path", { d: "M3 3v13a2 2 0 0 0 2 2h3" }]
    ];

    const FolderX = [
        [
            "path",
            {
                d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
            }
        ],
        ["path", { d: "m9.5 10.5 5 5" }],
        ["path", { d: "m14.5 10.5-5 5" }]
    ];

    const Folders = [
        [
            "path",
            {
                d: "M20 5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h2.5a1.5 1.5 0 0 1 1.2.6l.6.8a1.5 1.5 0 0 0 1.2.6z"
            }
        ],
        ["path", { d: "M3 8.268a2 2 0 0 0-1 1.738V19a2 2 0 0 0 2 2h11a2 2 0 0 0 1.732-1" }]
    ];

    const Footprints = [
        [
            "path",
            {
                d: "M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"
            }
        ],
        [
            "path",
            {
                d: "M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"
            }
        ],
        ["path", { d: "M16 17h4" }],
        ["path", { d: "M4 13h4" }]
    ];

    const Funnel = [
        [
            "path",
            {
                d: "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"
            }
        ]
    ];

    const Gem = [
        ["path", { d: "M10.5 3 8 9l4 13 4-13-2.5-6" }],
        [
            "path",
            {
                d: "M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z"
            }
        ],
        ["path", { d: "M2 9h20" }]
    ];

    const GraduationCap = [
        [
            "path",
            {
                d: "M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"
            }
        ],
        ["path", { d: "M22 10v6" }],
        ["path", { d: "M6 12.5V16a6 3 0 0 0 12 0v-3.5" }]
    ];

    const HardDrive = [
        ["path", { d: "M10 16h.01" }],
        [
            "path",
            {
                d: "M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"
            }
        ],
        ["path", { d: "M21.946 12.013H2.054" }],
        ["path", { d: "M6 16h.01" }]
    ];

    const Heading1 = [
        ["path", { d: "M4 12h8" }],
        ["path", { d: "M4 18V6" }],
        ["path", { d: "M12 18V6" }],
        ["path", { d: "m17 12 3-2v8" }]
    ];

    const Heading2 = [
        ["path", { d: "M4 12h8" }],
        ["path", { d: "M4 18V6" }],
        ["path", { d: "M12 18V6" }],
        ["path", { d: "M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1" }]
    ];

    const Heading3 = [
        ["path", { d: "M4 12h8" }],
        ["path", { d: "M4 18V6" }],
        ["path", { d: "M12 18V6" }],
        ["path", { d: "M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2" }],
        ["path", { d: "M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" }]
    ];

    const Heart = [
        [
            "path",
            {
                d: "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"
            }
        ]
    ];

    const Highlighter = [
        ["path", { d: "m9 11-6 6v3h9l3-3" }],
        ["path", { d: "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" }]
    ];

    const Hourglass = [
        ["path", { d: "M5 22h14" }],
        ["path", { d: "M5 2h14" }],
        ["path", { d: "M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" }],
        ["path", { d: "M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" }]
    ];

    const House = [
        ["path", { d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" }],
        [
            "path",
            {
                d: "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
            }
        ]
    ];

    const Image = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }],
        ["circle", { cx: "9", cy: "9", r: "2" }],
        ["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }]
    ];

    const ImageOff = [
        ["line", { x1: "2", x2: "22", y1: "2", y2: "22" }],
        ["path", { d: "M10.41 10.41a2 2 0 1 1-2.83-2.83" }],
        ["line", { x1: "13.5", x2: "6", y1: "13.5", y2: "21" }],
        ["line", { x1: "18", x2: "21", y1: "12", y2: "15" }],
        ["path", { d: "M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59" }],
        ["path", { d: "M21 15V5a2 2 0 0 0-2-2H9" }]
    ];

    const Inbox = [
        ["polyline", { points: "22 12 16 12 14 15 10 15 8 12 2 12" }],
        [
            "path",
            {
                d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"
            }
        ]
    ];

    const Info = [
        ["circle", { cx: "12", cy: "12", r: "10" }],
        ["path", { d: "M12 16v-4" }],
        ["path", { d: "M12 8h.01" }]
    ];

    const Italic = [
        ["line", { x1: "19", x2: "10", y1: "4", y2: "4" }],
        ["line", { x1: "14", x2: "5", y1: "20", y2: "20" }],
        ["line", { x1: "15", x2: "9", y1: "4", y2: "20" }]
    ];

    const KeyRound = [
        [
            "path",
            {
                d: "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"
            }
        ],
        ["circle", { cx: "16.5", cy: "7.5", r: ".5", fill: "currentColor" }]
    ];

    const Keyboard = [
        ["path", { d: "M10 8h.01" }],
        ["path", { d: "M12 12h.01" }],
        ["path", { d: "M14 8h.01" }],
        ["path", { d: "M16 12h.01" }],
        ["path", { d: "M18 8h.01" }],
        ["path", { d: "M6 8h.01" }],
        ["path", { d: "M7 16h10" }],
        ["path", { d: "M8 12h.01" }],
        ["rect", { width: "20", height: "16", x: "2", y: "4", rx: "2" }]
    ];

    const Landmark = [
        ["path", { d: "M10 18v-7" }],
        [
            "path",
            { d: "M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z" }
        ],
        ["path", { d: "M14 18v-7" }],
        ["path", { d: "M18 18v-7" }],
        ["path", { d: "M3 22h18" }],
        ["path", { d: "M6 18v-7" }]
    ];

    const Layers = [
        [
            "path",
            {
                d: "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"
            }
        ],
        ["path", { d: "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" }],
        ["path", { d: "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" }]
    ];

    const LayoutGrid = [
        ["rect", { width: "7", height: "7", x: "3", y: "3", rx: "1" }],
        ["rect", { width: "7", height: "7", x: "14", y: "3", rx: "1" }],
        ["rect", { width: "7", height: "7", x: "14", y: "14", rx: "1" }],
        ["rect", { width: "7", height: "7", x: "3", y: "14", rx: "1" }]
    ];

    const Library = [
        ["path", { d: "m16 6 4 14" }],
        ["path", { d: "M12 6v14" }],
        ["path", { d: "M8 8v12" }],
        ["path", { d: "M4 4v16" }]
    ];

    const LibraryBig = [
        ["rect", { width: "8", height: "18", x: "3", y: "3", rx: "1" }],
        ["path", { d: "M7 3v18" }],
        [
            "path",
            {
                d: "M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z"
            }
        ]
    ];

    const Lightbulb = [
        [
            "path",
            {
                d: "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"
            }
        ],
        ["path", { d: "M9 18h6" }],
        ["path", { d: "M10 22h4" }]
    ];

    const Link = [
        ["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }],
        ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }]
    ];

    const List = [
        ["path", { d: "M3 5h.01" }],
        ["path", { d: "M3 12h.01" }],
        ["path", { d: "M3 19h.01" }],
        ["path", { d: "M8 5h13" }],
        ["path", { d: "M8 12h13" }],
        ["path", { d: "M8 19h13" }]
    ];

    const ListChevronsDownUp = [
        ["path", { d: "M3 5h8" }],
        ["path", { d: "M3 12h8" }],
        ["path", { d: "M3 19h8" }],
        ["path", { d: "m15 5 3 3 3-3" }],
        ["path", { d: "m15 19 3-3 3 3" }]
    ];

    const ListChevronsUpDown = [
        ["path", { d: "M3 5h8" }],
        ["path", { d: "M3 12h8" }],
        ["path", { d: "M3 19h8" }],
        ["path", { d: "m15 8 3-3 3 3" }],
        ["path", { d: "m15 16 3 3 3-3" }]
    ];

    const ListOrdered = [
        ["path", { d: "M11 5h10" }],
        ["path", { d: "M11 12h10" }],
        ["path", { d: "M11 19h10" }],
        ["path", { d: "M4 4h1v5" }],
        ["path", { d: "M4 9h2" }],
        ["path", { d: "M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02" }]
    ];

    const LoaderCircle = [["path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }]];

    const Lock = [
        ["rect", { width: "18", height: "11", x: "3", y: "11", rx: "2", ry: "2" }],
        ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }]
    ];

    const LogOut = [
        ["path", { d: "m16 17 5-5-5-5" }],
        ["path", { d: "M21 12H9" }],
        ["path", { d: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" }]
    ];

    const Mail = [
        ["path", { d: "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7" }],
        ["rect", { x: "2", y: "4", width: "20", height: "16", rx: "2" }]
    ];

    const MapPin = [
        [
            "path",
            {
                d: "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"
            }
        ],
        ["circle", { cx: "12", cy: "10", r: "3" }]
    ];

    const Maximize2 = [
        ["path", { d: "M15 3h6v6" }],
        ["path", { d: "m21 3-7 7" }],
        ["path", { d: "m3 21 7-7" }],
        ["path", { d: "M9 21H3v-6" }]
    ];

    const Merge = [
        ["path", { d: "m8 6 4-4 4 4" }],
        ["path", { d: "M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22" }],
        ["path", { d: "m20 22-5-5" }]
    ];

    const MessageCircleQuestionMark = [
        [
            "path",
            {
                d: "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"
            }
        ],
        ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
        ["path", { d: "M12 17h.01" }]
    ];

    const MessageSquareMore = [
        [
            "path",
            {
                d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"
            }
        ],
        ["path", { d: "M12 11h.01" }],
        ["path", { d: "M16 11h.01" }],
        ["path", { d: "M8 11h.01" }]
    ];

    const Microscope = [
        ["path", { d: "M6 18h8" }],
        ["path", { d: "M3 22h18" }],
        ["path", { d: "M14 22a7 7 0 1 0 0-14h-1" }],
        ["path", { d: "M9 14h2" }],
        ["path", { d: "M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z" }],
        ["path", { d: "M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3" }]
    ];

    const Minus = [["path", { d: "M5 12h14" }]];

    const Monitor = [
        ["rect", { width: "20", height: "14", x: "2", y: "3", rx: "2" }],
        ["line", { x1: "8", x2: "16", y1: "21", y2: "21" }],
        ["line", { x1: "12", x2: "12", y1: "17", y2: "21" }]
    ];

    const MonitorSmartphone = [
        ["path", { d: "M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8" }],
        ["path", { d: "M10 19v-3.96 3.15" }],
        ["path", { d: "M7 19h5" }],
        ["rect", { width: "6", height: "10", x: "16", y: "12", rx: "2" }]
    ];

    const Moon = [
        [
            "path",
            {
                d: "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"
            }
        ]
    ];

    const MopSparkles = [
        ["path", { d: "M10 22a3 3 0 01-3-3" }],
        ["path", { d: "M10 22c2.761 0 5-1.79 5-4-4.42 0-4.08-5-8.5-5a4.501 4.501 0 000 9z" }],
        ["path", { d: "M10 3H8" }],
        ["path", { d: "M12.5 11.5 22 2" }],
        ["path", { d: "M20 13v4" }],
        ["path", { d: "M22 15h-4" }],
        ["path", { d: "M4 5v4" }],
        ["path", { d: "M6 7H2" }],
        [
            "path",
            {
                d: "m6.98 13.02 2.665-2.664a1.21 1.21 0 011.71 0l2.29 2.288a1.21 1.21 0 010 1.712l-2.088 2.087"
            }
        ],
        ["path", { d: "M9 2v2" }]
    ];

    const MoveHorizontal = [
        ["path", { d: "m18 8 4 4-4 4" }],
        ["path", { d: "M2 12h20" }],
        ["path", { d: "m6 8-4 4 4 4" }]
    ];

    const MoveVertical = [
        ["path", { d: "M12 2v20" }],
        ["path", { d: "m8 18 4 4 4-4" }],
        ["path", { d: "m8 6 4-4 4 4" }]
    ];

    const Network = [
        ["rect", { x: "16", y: "16", width: "6", height: "6", rx: "1" }],
        ["rect", { x: "2", y: "16", width: "6", height: "6", rx: "1" }],
        ["rect", { x: "9", y: "2", width: "6", height: "6", rx: "1" }],
        ["path", { d: "M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" }],
        ["path", { d: "M12 12V8" }]
    ];

    const Newspaper = [
        ["path", { d: "M15 18h-5" }],
        ["path", { d: "M18 14h-8" }],
        [
            "path",
            {
                d: "M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0v-9a2 2 0 0 1 2-2h2"
            }
        ],
        ["rect", { width: "8", height: "4", x: "10", y: "6", rx: "1" }]
    ];

    const NotebookText = [
        ["path", { d: "M2 6h4" }],
        ["path", { d: "M2 10h4" }],
        ["path", { d: "M2 14h4" }],
        ["path", { d: "M2 18h4" }],
        ["rect", { width: "16", height: "20", x: "4", y: "2", rx: "2" }],
        ["path", { d: "M9.5 8h5" }],
        ["path", { d: "M9.5 12H16" }],
        ["path", { d: "M9.5 16H14" }]
    ];

    const NotepadText = [
        ["path", { d: "M8 2v4" }],
        ["path", { d: "M12 2v4" }],
        ["path", { d: "M16 2v4" }],
        ["rect", { width: "16", height: "18", x: "4", y: "4", rx: "2" }],
        ["path", { d: "M8 10h6" }],
        ["path", { d: "M8 14h8" }],
        ["path", { d: "M8 18h5" }]
    ];

    const Origami = [
        ["path", { d: "M12 12V4a1 1 0 0 1 1-1h6.297a1 1 0 0 1 .651 1.759l-4.696 4.025" }],
        [
            "path",
            { d: "m12 21-7.414-7.414A2 2 0 0 1 4 12.172V6.415a1.002 1.002 0 0 1 1.707-.707L20 20.009" }
        ],
        [
            "path",
            {
                d: "m12.214 3.381 8.414 14.966a1 1 0 0 1-.167 1.199l-1.168 1.163a1 1 0 0 1-.706.291H6.351a1 1 0 0 1-.625-.219L3.25 18.8a1 1 0 0 1 .631-1.781l4.165.027"
            }
        ]
    ];

    const PackageCheck = [
        ["path", { d: "M12 22V12" }],
        ["path", { d: "m16 17 2 2 4-4" }],
        [
            "path",
            {
                d: "M21 11.127V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.729l7 4a2 2 0 0 0 2 .001l1.32-.753"
            }
        ],
        ["path", { d: "M3.29 7 12 12l8.71-5" }],
        ["path", { d: "m7.5 4.27 8.997 5.148" }]
    ];

    const PackageOpen = [
        ["path", { d: "M12 22v-9" }],
        [
            "path",
            {
                d: "M15.17 2.21a1.67 1.67 0 0 1 1.63 0L21 4.57a1.93 1.93 0 0 1 0 3.36L8.82 14.79a1.655 1.655 0 0 1-1.64 0L3 12.43a1.93 1.93 0 0 1 0-3.36z"
            }
        ],
        [
            "path",
            {
                d: "M20 13v3.87a2.06 2.06 0 0 1-1.11 1.83l-6 3.08a1.93 1.93 0 0 1-1.78 0l-6-3.08A2.06 2.06 0 0 1 4 16.87V13"
            }
        ],
        [
            "path",
            {
                d: "M21 12.43a1.93 1.93 0 0 0 0-3.36L8.83 2.2a1.64 1.64 0 0 0-1.63 0L3 4.57a1.93 1.93 0 0 0 0 3.36l12.18 6.86a1.636 1.636 0 0 0 1.63 0z"
            }
        ]
    ];

    const Palette = [
        [
            "path",
            {
                d: "M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"
            }
        ],
        ["circle", { cx: "13.5", cy: "6.5", r: ".5", fill: "currentColor" }],
        ["circle", { cx: "17.5", cy: "10.5", r: ".5", fill: "currentColor" }],
        ["circle", { cx: "6.5", cy: "12.5", r: ".5", fill: "currentColor" }],
        ["circle", { cx: "8.5", cy: "7.5", r: ".5", fill: "currentColor" }]
    ];

    const PanelBottom = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M3 15h18" }]
    ];

    const PanelLeft = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M9 3v18" }]
    ];

    const PanelRightDashed = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M15 14v1" }],
        ["path", { d: "M15 19v2" }],
        ["path", { d: "M15 3v2" }],
        ["path", { d: "M15 9v1" }]
    ];

    const Paperclip = [
        [
            "path",
            {
                d: "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"
            }
        ]
    ];

    const PenTool = [
        [
            "path",
            {
                d: "m18 13-.654-4.736a4 4 0 00-2.756-3.266l-9.163-2.9a2 2 0 00-2.017.493l-.82.819a2 2 0 00-.492 2.017l2.9 9.163a4 4 0 003.266 2.756L13 18"
            }
        ],
        [
            "path",
            {
                d: "M18.648 12.352a1.205 1.205 0 011.704 0l1.296 1.296a1.205 1.205 0 010 1.704l-6.296 6.296a1.205 1.205 0 01-1.704 0l-1.296-1.296a1.205 1.205 0 010-1.704z"
            }
        ],
        ["path", { d: "m3 3 6.586 6.586" }],
        ["circle", { cx: "11", cy: "11", r: "2" }]
    ];

    const Pencil = [
        [
            "path",
            {
                d: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
            }
        ],
        ["path", { d: "m15 5 4 4" }]
    ];

    const Pickaxe = [
        ["path", { d: "m14 13-8.381 8.38a1 1 0 0 1-3.001-3L11 9.999" }],
        [
            "path",
            {
                d: "M15.973 4.027A13 13 0 0 0 5.902 2.373c-1.398.342-1.092 2.158.277 2.601a19.9 19.9 0 0 1 5.822 3.024"
            }
        ],
        [
            "path",
            {
                d: "M16.001 11.999a19.9 19.9 0 0 1 3.024 5.824c.444 1.369 2.26 1.676 2.603.278A13 13 0 0 0 20 8.069"
            }
        ],
        [
            "path",
            {
                d: "M18.352 3.352a1.205 1.205 0 0 0-1.704 0l-5.296 5.296a1.205 1.205 0 0 0 0 1.704l2.296 2.296a1.205 1.205 0 0 0 1.704 0l5.296-5.296a1.205 1.205 0 0 0 0-1.704z"
            }
        ]
    ];

    const Pin = [
        ["path", { d: "M12 17v5" }],
        [
            "path",
            {
                d: "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
            }
        ]
    ];

    const PinOff = [
        ["path", { d: "M12 17v5" }],
        ["path", { d: "M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" }],
        ["path", { d: "m2 2 20 20" }],
        ["path", { d: "M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" }]
    ];

    const Plus = [
        ["path", { d: "M5 12h14" }],
        ["path", { d: "M12 5v14" }]
    ];

    const Quote = [
        [
            "path",
            {
                d: "M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"
            }
        ],
        [
            "path",
            {
                d: "M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"
            }
        ]
    ];

    const RefreshCcw = [
        ["path", { d: "M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }],
        ["path", { d: "M3 3v5h5" }],
        ["path", { d: "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" }],
        ["path", { d: "M16 16h5v5" }]
    ];

    const RefreshCw = [
        ["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }],
        ["path", { d: "M21 3v5h-5" }],
        ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }],
        ["path", { d: "M8 16H3v5" }]
    ];

    const Rocket = [
        ["path", { d: "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" }],
        [
            "path",
            {
                d: "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09"
            }
        ],
        [
            "path",
            {
                d: "M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z"
            }
        ],
        ["path", { d: "M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" }]
    ];

    const RotateCcw = [
        ["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }],
        ["path", { d: "M3 3v5h5" }]
    ];

    const RotateCcwClock = [
        ["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }],
        ["path", { d: "M3 3v5h5" }],
        ["path", { d: "M12 7v5l4 2" }]
    ];

    const RotateCw = [
        ["path", { d: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" }],
        ["path", { d: "M21 3v5h-5" }]
    ];

    const Route = [
        ["circle", { cx: "6", cy: "19", r: "3" }],
        ["path", { d: "M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" }],
        ["circle", { cx: "18", cy: "5", r: "3" }]
    ];

    const SavePen = [
        ["path", { d: "M13.33 13H8a1 1 0 00-1 1v7" }],
        [
            "path",
            {
                d: "M14.363 17.634a2 2 0 00-.506.854l-.837 2.87a.5.5 0 00.62.62l2.87-.837a2 2 0 00.854-.506l4.013-4.009a1 1 0 10-3.004-3.004z"
            }
        ],
        ["path", { d: "M7 3v4a1 1 0 001 1h7" }],
        [
            "path",
            { d: "M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h10.2a2 2 0 011.4.6l3.8 3.8a2 2 0 01.6 1.4v.3" }
        ]
    ];

    const Scale = [
        ["path", { d: "M12 3v18" }],
        ["path", { d: "m19 8 3 8a5 5 0 0 1-6 0zV7" }],
        ["path", { d: "M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1" }],
        ["path", { d: "m5 8 3 8a5 5 0 0 1-6 0zV7" }],
        ["path", { d: "M7 21h10" }]
    ];

    const Scan = [
        ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
        ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
        ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
        ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }]
    ];

    const Scissors = [
        ["circle", { cx: "6", cy: "6", r: "3" }],
        ["path", { d: "M8.12 8.12 12 12" }],
        ["path", { d: "M20 4 8.12 15.88" }],
        ["circle", { cx: "6", cy: "18", r: "3" }],
        ["path", { d: "M14.8 14.8 20 20" }]
    ];

    const Scroll = [
        ["path", { d: "M19 17V5a2 2 0 0 0-2-2H4" }],
        [
            "path",
            {
                d: "M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"
            }
        ]
    ];

    const Search = [
        ["path", { d: "m21 21-4.34-4.34" }],
        ["circle", { cx: "11", cy: "11", r: "8" }]
    ];

    const SearchAlert = [
        ["circle", { cx: "11", cy: "11", r: "8" }],
        ["path", { d: "m21 21-4.3-4.3" }],
        ["path", { d: "M11 7v4" }],
        ["path", { d: "M11 15h.01" }]
    ];

    const SearchCheck = [
        ["path", { d: "m8 11 2 2 4-4" }],
        ["circle", { cx: "11", cy: "11", r: "8" }],
        ["path", { d: "m21 21-4.3-4.3" }]
    ];

    const SearchX = [
        ["path", { d: "m13.5 8.5-5 5" }],
        ["path", { d: "m8.5 8.5 5 5" }],
        ["circle", { cx: "11", cy: "11", r: "8" }],
        ["path", { d: "m21 21-4.3-4.3" }]
    ];

    const Send = [
        [
            "path",
            {
                d: "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"
            }
        ],
        ["path", { d: "m21.854 2.147-10.94 10.939" }]
    ];

    const Settings = [
        [
            "path",
            {
                d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"
            }
        ],
        ["circle", { cx: "12", cy: "12", r: "3" }]
    ];

    const Sheet = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }],
        ["line", { x1: "3", x2: "21", y1: "9", y2: "9" }],
        ["line", { x1: "3", x2: "21", y1: "15", y2: "15" }],
        ["line", { x1: "9", x2: "9", y1: "9", y2: "21" }],
        ["line", { x1: "15", x2: "15", y1: "9", y2: "21" }]
    ];

    const ShelvingUnit = [
        ["path", { d: "M12 12V9a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3" }],
        ["path", { d: "M16 20v-3a1 1 0 0 0-1-1h-2a1 1 0 0 0-1 1v3" }],
        ["path", { d: "M20 22V2" }],
        ["path", { d: "M4 12h16" }],
        ["path", { d: "M4 20h16" }],
        ["path", { d: "M4 2v20" }],
        ["path", { d: "M4 4h16" }]
    ];

    const SlidersHorizontal = [
        ["path", { d: "M10 5H3" }],
        ["path", { d: "M12 19H3" }],
        ["path", { d: "M14 3v4" }],
        ["path", { d: "M16 17v4" }],
        ["path", { d: "M21 12h-9" }],
        ["path", { d: "M21 19h-5" }],
        ["path", { d: "M21 5h-7" }],
        ["path", { d: "M8 10v4" }],
        ["path", { d: "M8 12H3" }]
    ];

    const Smartphone = [
        ["rect", { width: "14", height: "20", x: "5", y: "2", rx: "2", ry: "2" }],
        ["path", { d: "M12 18h.01" }]
    ];

    const Sparkle = [
        [
            "path",
            {
                d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
            }
        ]
    ];

    const Sparkles = [
        [
            "path",
            {
                d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
            }
        ],
        ["path", { d: "M20 2v4" }],
        ["path", { d: "M22 4h-4" }],
        ["circle", { cx: "4", cy: "20", r: "2" }]
    ];

    const Square = [["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }]];

    const SquareActivity = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M17 12h-2l-2 5-2-10-2 5H7" }]
    ];

    const SquareChevronDown = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "m16 10-4 4-4-4" }]
    ];

    const SquareChevronRight = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "m10 8 4 4-4 4" }]
    ];

    const SquareChevronUp = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "m8 14 4-4 4 4" }]
    ];

    const SquareDashedPlus = [
        ["path", { d: "M5 3a2 2 0 0 0-2 2" }],
        ["path", { d: "M19 3a2 2 0 0 1 2 2" }],
        ["path", { d: "M21 19a2 2 0 0 1-2 2" }],
        ["path", { d: "M5 21a2 2 0 0 1-2-2" }],
        ["path", { d: "M9 3h1" }],
        ["path", { d: "M9 21h1" }],
        ["path", { d: "M14 3h1" }],
        ["path", { d: "M14 21h1" }],
        ["path", { d: "M3 9v1" }],
        ["path", { d: "M21 9v1" }],
        ["path", { d: "M3 14v1" }],
        ["path", { d: "M21 14v1" }],
        ["path", { d: "M8 12h8" }],
        ["path", { d: "M12 8v8" }]
    ];

    const SquareDashedText = [
        ["path", { d: "M14 21h1" }],
        ["path", { d: "M14 3h1" }],
        ["path", { d: "M19 3a2 2 0 0 1 2 2" }],
        ["path", { d: "M21 14v1" }],
        ["path", { d: "M21 19a2 2 0 0 1-2 2" }],
        ["path", { d: "M21 9v1" }],
        ["path", { d: "M3 14v1" }],
        ["path", { d: "M3 9v1" }],
        ["path", { d: "M5 21a2 2 0 0 1-2-2" }],
        ["path", { d: "M5 3a2 2 0 0 0-2 2" }],
        ["path", { d: "M7 12h10" }],
        ["path", { d: "M7 16h6" }],
        ["path", { d: "M7 8h8" }],
        ["path", { d: "M9 21h1" }],
        ["path", { d: "M9 3h1" }]
    ];

    const SquareDashedXCorner = [
        ["path", { d: "M14 3h1" }],
        ["path", { d: "m16 16 5 5" }],
        ["path", { d: "M19 3a2 2 0 012 2" }],
        ["path", { d: "m21 16-5 5" }],
        ["path", { d: "M21 9v1" }],
        ["path", { d: "M3 14v1" }],
        ["path", { d: "M3 9v1" }],
        ["path", { d: "M5 21a2 2 0 01-2-2" }],
        ["path", { d: "M5 3a2 2 0 00-2 2" }],
        ["path", { d: "M9 21h1" }],
        ["path", { d: "M9 3h1" }]
    ];

    const SquareLibrary = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M7 7v10" }],
        ["path", { d: "M11 7v10" }],
        ["path", { d: "m15 7 2 10" }]
    ];

    const SquareMenu = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M7 8h10" }],
        ["path", { d: "M7 12h10" }],
        ["path", { d: "M7 16h10" }]
    ];

    const SquarePen = [
        ["path", { d: "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" }],
        [
            "path",
            {
                d: "M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"
            }
        ]
    ];

    const SquarePlus = [
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M8 12h8" }],
        ["path", { d: "M12 8v8" }]
    ];

    const SquareSquare = [
        ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }],
        ["rect", { x: "8", y: "8", width: "8", height: "8", rx: "1" }]
    ];

    const Stamp = [
        ["path", { d: "M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13" }],
        [
            "path",
            {
                d: "M20 15.5a2.5 2.5 0 0 0-2.5-2.5h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1z"
            }
        ],
        ["path", { d: "M5 22h14" }]
    ];

    const Star = [
        [
            "path",
            {
                d: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"
            }
        ]
    ];

    const StarCheck = [
        [
            "path",
            {
                d: "m19.06 12.501 2.78-2.707a.53.53 0 0 0-.294-.905l-5.166-.755a2.1 2.1 0 0 1-1.595-1.16l-2.31-4.68a.53.53 0 0 0-.95.001L9.216 6.974a2.1 2.1 0 0 1-1.597 1.16l-5.165.755a.53.53 0 0 0-.294.906l3.736 3.637a2.1 2.1 0 0 1 .611 1.879l-.88 5.139a.53.53 0 0 0 .769.56l4.617-2.428.027-.014"
            }
        ],
        ["path", { d: "m15 18 2 2 4-4" }]
    ];

    const StarPlus = [
        [
            "path",
            {
                d: "M11.013 18.582 6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16l2.309-4.679a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904L20 11.5"
            }
        ],
        ["path", { d: "M15 18h6" }],
        ["path", { d: "M18 15v6" }]
    ];

    const Strikethrough = [
        ["path", { d: "M16 4H9a3 3 0 0 0-2.83 4" }],
        ["path", { d: "M14 12a4 4 0 0 1 0 8H6" }],
        ["line", { x1: "4", x2: "20", y1: "12", y2: "12" }]
    ];

    const Summary = [
        ["path", { d: "M15 4H7" }],
        ["path", { d: "m18 16 3 3-3 3" }],
        ["path", { d: "M3 4v13a2 2 0 0 0 2 2h16" }],
        ["path", { d: "M7 14h7" }],
        ["path", { d: "M7 9h12" }]
    ];

    const Sun = [
        ["circle", { cx: "12", cy: "12", r: "4" }],
        ["path", { d: "M12 2v2" }],
        ["path", { d: "M12 20v2" }],
        ["path", { d: "m4.93 4.93 1.41 1.41" }],
        ["path", { d: "m17.66 17.66 1.41 1.41" }],
        ["path", { d: "M2 12h2" }],
        ["path", { d: "M20 12h2" }],
        ["path", { d: "m6.34 17.66-1.41 1.41" }],
        ["path", { d: "m19.07 4.93-1.41 1.41" }]
    ];

    const Table = [
        ["path", { d: "M12 3v18" }],
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M3 9h18" }],
        ["path", { d: "M3 15h18" }]
    ];

    const TableProperties = [
        ["path", { d: "M15 3v18" }],
        ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
        ["path", { d: "M21 9H3" }],
        ["path", { d: "M21 15H3" }]
    ];

    const Tablet = [
        ["rect", { width: "16", height: "20", x: "4", y: "2", rx: "2", ry: "2" }],
        ["line", { x1: "12", x2: "12.01", y1: "18", y2: "18" }]
    ];

    const Tag = [
        [
            "path",
            {
                d: "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"
            }
        ],
        ["circle", { cx: "7.5", cy: "7.5", r: ".5", fill: "currentColor" }]
    ];

    const TagPlus = [
        ["path", { d: "M16 13h6" }],
        [
            "path",
            {
                d: "m16.5 6.5-3.914-3.914A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l1.79-1.79"
            }
        ],
        ["path", { d: "M19 10v6" }],
        ["circle", { cx: "7.5", cy: "7.5", r: ".5", fill: "currentColor" }]
    ];

    const Tags = [
        [
            "path",
            {
                d: "M13.172 2a2 2 0 0 1 1.414.586l6.71 6.71a2.4 2.4 0 0 1 0 3.408l-4.592 4.592a2.4 2.4 0 0 1-3.408 0l-6.71-6.71A2 2 0 0 1 6 9.172V3a1 1 0 0 1 1-1z"
            }
        ],
        ["path", { d: "M2 7v6.172a2 2 0 0 0 .586 1.414l6.71 6.71a2.4 2.4 0 0 0 3.191.193" }],
        ["circle", { cx: "10.5", cy: "6.5", r: ".5", fill: "currentColor" }]
    ];

    const TextSearch = [
        ["path", { d: "M21 5H3" }],
        ["path", { d: "M10 12H3" }],
        ["path", { d: "M10 19H3" }],
        ["circle", { cx: "17", cy: "15", r: "3" }],
        ["path", { d: "m21 19-1.9-1.9" }]
    ];

    const Trash = [
        ["path", { d: "M10 11v6" }],
        ["path", { d: "M14 11v6" }],
        ["path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }],
        ["path", { d: "M3 6h18" }],
        ["path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }]
    ];

    const TriangleAlert = [
        ["path", { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" }],
        ["path", { d: "M12 9v4" }],
        ["path", { d: "M12 17h.01" }]
    ];

    const Trophy = [
        ["path", { d: "M10 14.66V17a1 1 0 0 1-1 1 2 2 0 0 0-2 2v2" }],
        ["path", { d: "M14 14.66V17a1 1 0 0 0 1 1 2 2 0 0 1 2 2v2" }],
        ["path", { d: "M17.916 10H19.5A2.5 2.5 0 0 0 22 7.5V5a1 1 0 0 0-1-1h-3" }],
        ["path", { d: "M4 22h16" }],
        ["path", { d: "M6 9a6 6 0 0 0 12 0V3a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z" }],
        ["path", { d: "M6.084 10H4.5A2.5 2.5 0 0 1 2 7.5V5a1 1 0 0 1 1-1h3" }]
    ];

    const Underline = [
        ["path", { d: "M6 4v6a6 6 0 0 0 12 0V4" }],
        ["line", { x1: "4", x2: "20", y1: "20", y2: "20" }]
    ];

    const Undo2 = [
        ["path", { d: "M9 14 4 9l5-5" }],
        ["path", { d: "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" }]
    ];

    const Unlink = [
        [
            "path",
            {
                d: "m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"
            }
        ],
        [
            "path",
            { d: "m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71" }
        ],
        ["line", { x1: "8", x2: "8", y1: "2", y2: "5" }],
        ["line", { x1: "2", x2: "5", y1: "8", y2: "8" }],
        ["line", { x1: "16", x2: "16", y1: "19", y2: "22" }],
        ["line", { x1: "19", x2: "22", y1: "16", y2: "16" }]
    ];

    const Unplug = [
        ["path", { d: "m19 5 3-3" }],
        ["path", { d: "m2 22 3-3" }],
        ["path", { d: "M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" }],
        ["path", { d: "M7.5 13.5 10 11" }],
        ["path", { d: "M10.5 16.5 13 14" }],
        ["path", { d: "m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z" }]
    ];

    const Upload = [
        ["path", { d: "M12 3v12" }],
        ["path", { d: "m17 8-5-5-5 5" }],
        ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }]
    ];

    const UserRound = [
        ["circle", { cx: "12", cy: "8", r: "5" }],
        ["path", { d: "M20 21a8 8 0 0 0-16 0" }]
    ];

    const UserRoundStar = [
        [
            "path",
            {
                d: "M16.051 12.616a1 1 0 0 1 1.909.024l.737 1.452a1 1 0 0 0 .737.535l1.634.256a1 1 0 0 1 .588 1.806l-1.172 1.168a1 1 0 0 0-.282.866l.259 1.613a1 1 0 0 1-1.541 1.134l-1.465-.75a1 1 0 0 0-.912 0l-1.465.75a1 1 0 0 1-1.539-1.133l.258-1.613a1 1 0 0 0-.282-.867l-1.156-1.152a1 1 0 0 1 .572-1.822l1.633-.256a1 1 0 0 0 .737-.535z"
            }
        ],
        ["path", { d: "M2 21a8 8 0 0 1 6.778-7.905" }],
        ["path", { d: "M8.927 12.885a5 5 0 1 1 6.061-4.535" }]
    ];

    const Wallpaper = [
        ["path", { d: "M12 17v4" }],
        ["path", { d: "M8 21h8" }],
        ["path", { d: "m9 17 6.1-6.1a2 2 0 0 1 2.81.01L22 15" }],
        ["circle", { cx: "8", cy: "9", r: "2" }],
        ["rect", { x: "2", y: "3", width: "20", height: "14", rx: "2" }]
    ];

    const Wrench = [
        [
            "path",
            {
                d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"
            }
        ]
    ];

    const X = [
        ["path", { d: "M18 6 6 18" }],
        ["path", { d: "m6 6 12 12" }]
    ];

    const Zap = [
        [
            "path",
            {
                d: "M15.914 4a1.5 1.5 0 00-2.474-1.561l-9 9A1.5 1.5 0 005.5 14h4.002a.5.5 0 01.471.666L8.086 20a1.5 1.5 0 002.475 1.56l9-9A1.5 1.5 0 0018.5 10h-3.997a.5.5 0 01-.472-.667z"
            }
        ]
    ];

    const iconAndAliases = {
        Activity: Activity,
        AppWindow: AppWindow,
        Archive: Archive,
        ArrowDown: ArrowDown,
        ArrowDownNarrowWide: ArrowDownNarrowWide,
        ArrowLeft: ArrowLeft,
        ArrowLeftRight: ArrowLeftRight,
        ArrowRight: ArrowRight,
        ArrowUp: ArrowUp,
        Atom: Atom,
        BadgeCheck: BadgeCheck,
        Bell: Bell,
        Blocks: Blocks,
        Bold: Bold,
        Bolt: Bolt,
        Book: Book,
        BookMarked: BookBookmark,
        BookOpen: BookOpen,
        BookOpenText: BookOpenText,
        BookText: BookText,
        Bookmark: Bookmark,
        BookmarkCheck: BookmarkCheck,
        BookmarkOff: BookmarkOff,
        BookmarkPlus: BookmarkPlus,
        Briefcase: Briefcase,
        Bug: Bug,
        Check: Check,
        ChevronDown: ChevronDown,
        ChevronFirst: ChevronFirst,
        ChevronLast: ChevronLast,
        ChevronLeft: ChevronLeft,
        ChevronRight: ChevronRight,
        ChevronUp: ChevronUp,
        Circle: Circle,
        CircleAlert: CircleAlert,
        CircleCheck: CircleCheck,
        CircleEllipsis: CircleEllipsis,
        CirclePlus: CirclePlus,
        CircleQuestionMark: CircleQuestionMark,
        CircleX: CircleX,
        ClipboardPaste: ClipboardPaste,
        ClipboardType: ClipboardType,
        Clock3: Clock3,
        Code: Code,
        Compass: Compass,
        Copy: Copy,
        Cpu: Cpu,
        Crown: Crown,
        Database: Database,
        Download: Download,
        Ellipsis: Ellipsis,
        EllipsisVertical: EllipsisVertical,
        ExternalLink: ExternalLink,
        Eye: Eye,
        EyeOff: EyeOff,
        Feather: Feather,
        File: File,
        FileDown: FileDown,
        FileOutput: FileOutput,
        FilePlusCorner: FilePlusCorner,
        FileSearch: FileSearch,
        FileText: FileText,
        FileUp: FileUp,
        Files: Files,
        Flame: Flame,
        FlaskConical: FlaskConical,
        Folder: Folder,
        FolderArchive: FolderArchive,
        FolderCheck: FolderCheck,
        FolderClock: FolderClock,
        FolderInput: FolderInput,
        FolderOpen: FolderOpen,
        FolderOutput: FolderOutput,
        FolderPlus: FolderPlus,
        FolderSearch: FolderSearch,
        FolderSync: FolderSync,
        FolderTree: FolderTree,
        FolderX: FolderX,
        Folders: Folders,
        Footprints: Footprints,
        Funnel: Funnel,
        Gem: Gem,
        GraduationCap: GraduationCap,
        HardDrive: HardDrive,
        Heading1: Heading1,
        Heading2: Heading2,
        Heading3: Heading3,
        Heart: Heart,
        Highlighter: Highlighter,
        History: RotateCcwClock,
        Hourglass: Hourglass,
        House: House,
        Image: Image,
        ImageOff: ImageOff,
        Inbox: Inbox,
        Info: Info,
        Italic: Italic,
        KeyRound: KeyRound,
        Keyboard: Keyboard,
        Landmark: Landmark,
        Layers: Layers,
        LayoutGrid: LayoutGrid,
        Library: Library,
        LibraryBig: LibraryBig,
        Lightbulb: Lightbulb,
        Link: Link,
        List: List,
        ListChevronsDownUp: ListChevronsDownUp,
        ListChevronsUpDown: ListChevronsUpDown,
        ListOrdered: ListOrdered,
        LoaderCircle: LoaderCircle,
        Lock: Lock,
        LogOut: LogOut,
        Mail: Mail,
        MapPin: MapPin,
        Maximize2: Maximize2,
        Merge: Merge,
        MessageCircleQuestionMark: MessageCircleQuestionMark,
        MessageSquareMore: MessageSquareMore,
        Microscope: Microscope,
        Minus: Minus,
        Monitor: Monitor,
        MonitorSmartphone: MonitorSmartphone,
        Moon: Moon,
        MopSparkles: MopSparkles,
        MoveHorizontal: MoveHorizontal,
        MoveVertical: MoveVertical,
        Network: Network,
        Newspaper: Newspaper,
        NotebookText: NotebookText,
        NotepadText: NotepadText,
        Origami: Origami,
        PackageCheck: PackageCheck,
        PackageOpen: PackageOpen,
        Palette: Palette,
        PanelBottom: PanelBottom,
        PanelLeft: PanelLeft,
        PanelRightDashed: PanelRightDashed,
        Paperclip: Paperclip,
        PenTool: PenTool,
        Pencil: Pencil,
        Pickaxe: Pickaxe,
        Pin: Pin,
        PinOff: PinOff,
        Plus: Plus,
        Quote: Quote,
        RefreshCcw: RefreshCcw,
        RefreshCw: RefreshCw,
        Rocket: Rocket,
        RotateCcw: RotateCcw,
        RotateCw: RotateCw,
        Route: Route,
        SavePen: SavePen,
        Scale: Scale,
        Scan: Scan,
        Scissors: Scissors,
        Scroll: Scroll,
        Search: Search,
        SearchAlert: SearchAlert,
        SearchCheck: SearchCheck,
        SearchX: SearchX,
        Send: Send,
        Settings: Settings,
        Sheet: Sheet,
        ShelvingUnit: ShelvingUnit,
        SlidersHorizontal: SlidersHorizontal,
        Smartphone: Smartphone,
        Sparkle: Sparkle,
        Sparkles: Sparkles,
        Square: Square,
        SquareActivity: SquareActivity,
        SquareChevronDown: SquareChevronDown,
        SquareChevronRight: SquareChevronRight,
        SquareChevronUp: SquareChevronUp,
        SquareDashedPlus: SquareDashedPlus,
        SquareDashedXCorner: SquareDashedXCorner,
        SquareLibrary: SquareLibrary,
        SquareMenu: SquareMenu,
        SquarePen: SquarePen,
        SquarePlus: SquarePlus,
        SquareSquare: SquareSquare,
        Stamp: Stamp,
        Star: Star,
        StarCheck: StarCheck,
        StarPlus: StarPlus,
        Strikethrough: Strikethrough,
        Summary: Summary,
        Sun: Sun,
        Table: Table,
        TableProperties: TableProperties,
        Tablet: Tablet,
        Tag: Tag,
        TagPlus: TagPlus,
        Tags: Tags,
        TextSearch: TextSearch,
        TextSelect: SquareDashedText,
        Trash2: Trash,
        TriangleAlert: TriangleAlert,
        Trophy: Trophy,
        Underline: Underline,
        Undo2: Undo2,
        Unlink: Unlink,
        Unplug: Unplug,
        Upload: Upload,
        UserRound: UserRound,
        UserRoundStar: UserRoundStar,
        Wallpaper: Wallpaper,
        Wrench: Wrench,
        X: X,
        Zap: Zap
    };

    const createIcons = ({
        icons = iconAndAliases,
        nameAttr = "data-lucide",
        attrs = {},
        root = document,
        inTemplates
    } = {}) => {
        if (!Object.values(icons).length) {
            throw new Error(
                "Please provide an icons object.\nIf you want to use all the icons you can import it like:\n `import { createIcons, icons } from 'lucide';\nlucide.createIcons({icons});`"
            );
        }
        if (typeof root === "undefined") {
            throw new Error("`createIcons()` only works in a browser environment.");
        }
        const elementsToReplace = Array.from(root.querySelectorAll(`[${nameAttr}]`));
        elementsToReplace.forEach((element) => replaceElement(element, { nameAttr, icons, attrs }));
        if (inTemplates) {
            const templates = Array.from(root.querySelectorAll("template"));
            templates.forEach(
                (template) => createIcons({
                    icons,
                    nameAttr,
                    attrs,
                    root: template.content,
                    inTemplates
                })
            );
        }
        if (nameAttr === "data-lucide") {
            const deprecatedElements = root.querySelectorAll("[icon-name]");
            if (deprecatedElements.length > 0) {
                console.warn(
                    "[Lucide] Some icons were found with the now deprecated icon-name attribute. These will still be replaced for backwards compatibility, but will no longer be supported in v1.0 and you should switch to data-lucide"
                );
                Array.from(deprecatedElements).forEach(
                    (element) => replaceElement(element, { nameAttr: "icon-name", icons, attrs })
                );
            }
        }
    };

    exports.createElement = createElement;
    exports.createIcons = createIcons;
    exports.icons = iconAndAliases;

}));
