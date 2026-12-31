// The workbench's user guide. It lives here — not inside the PLC table editor —
// so it is reachable from the main system (Learn -> Reference -> User guide).
// Everything is written for databases in general; the PLC/InfluxDB register model
// is confined to its own final section so it can be ignored or used as needed.
import React from 'react';
import styles from './TableEditorTabs.module.css';
import { Activity, ArrowRight, Barcode, BookOpen, Bot, ClipboardList, Code2, Columns3, Compass, Cpu, Database, ExternalLink, FileText, FileType, GraduationCap, Hash, Info, Layers, Lightbulb, List, Map, Network, Plug, Printer, RefreshCcw, Search, Share2, ShieldAlert, Smartphone, TableProperties, Users, Workflow, Zap } from 'lucide-react';

export default function UserGuide() {
  return (
    <div className={styles.tabContent}>

      {/* ── Welcome Banner ── */}
      <div className={styles.guideWelcome}>
        <div className={styles.guideWelcomeTitle}>Welcome to the Schema Editor</div>
        <div className={styles.guideWelcomeSub}>
          This tool helps you <strong>design, visualize, and export</strong> database schemas — 
          whether you're designing a new database from scratch, exploring one that already exists, or documenting an industrial PLC model.
          <br/><br/>
          No database experience? <strong>No problem.</strong> This guide walks you through everything step by step.
        </div>
        <div className={styles.guideWelcomeBadges}>
          <span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Beginner Friendly</span>
          <span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>176 Engines</span>
          <span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>Live &amp; Offline</span>
          <span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>38 Export Formats</span>
        </div>
      </div>

      {/* ── Quick Links ── */}
      <div className={styles.guideSection}>
        <div className={styles.guideSectionTitle}><Compass size={18} color="#3b82f6" /> Quick Start</div>
        <div className={styles.guideSectionSub}>Click any link to jump to that section</div>
        <div className={styles.guideQuickLinks}>
          <a className={styles.guideQuickLink} href="#gs-wizard"><Lightbulb size={14} color="var(--brand-orange)" /> Quick Wizard</a>
          <a className={styles.guideQuickLink} href="#gs-ai"><Bot size={14} color="var(--accent-primary)" /> AI Assistant</a>
          <a className={styles.guideQuickLink} href="#gs-getting-started"><ArrowRight size={14} color="#3b82f6" /> Getting Started</a>
          <a className={styles.guideQuickLink} href="#gs-schema"><TableProperties size={14} color="#10b981" /> Schema Editor</a>
          <a className={styles.guideQuickLink} href="#gs-diagram"><Workflow size={14} color="#8b5cf6" /> Diagram View</a>
          <a className={styles.guideQuickLink} href="#gs-collab"><Users size={14} color="#06b6d4" /> Collaboration</a>
          <a className={styles.guideQuickLink} href="#gs-export"><Share2 size={14} color="#06b6d4" /> Exporting</a>
          <a className={styles.guideQuickLink} href="#gs-learn"><GraduationCap size={14} color="#22d3ee" /> Learn SQL</a>
          <a className={styles.guideQuickLink} href="#gs-connect"><Plug size={14} color="#22c55e" /> Live Databases</a>
          <a className={styles.guideQuickLink} href="#gs-data"><TableProperties size={14} color="#f59e0b" /> Working With Data</a>
          <a className={styles.guideQuickLink} href="#gs-reports"><Printer size={14} color="#ec4899" /> Reports &amp; Barcodes</a>
          <a className={styles.guideQuickLink} href="#gs-more"><Compass size={14} color="#3b82f6" /> More Tools</a>
          <a className={styles.guideQuickLink} href="#gs-glossary"><BookOpen size={14} color="#ec4899" /> Glossary</a>
          <a className={styles.guideQuickLink} href="#gs-plc"><Cpu size={14} color="#22d3ee" /> PLC / InfluxDB</a>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  NEW! Quick Start Wizard - Beginner Friendly         */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-wizard">
        <div className={styles.guideSectionTitle}><Lightbulb size={18} color="var(--brand-orange)" /> Quick start wizard</div>
        <div className={styles.guideSectionSub}>Create a first schema by answering a few questions</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#7f1d1d'}}><Lightbulb size={16} color="#fdba74" /></span>
              For Complete Beginners
            </h3>
            <p className={styles.guideText}>
              If you&apos;re new to database schemas, click the lightbulb button (<strong>Quick start wizard</strong>) in the top bar. 
              It will guide you through creating your first schema with simple questions — no technical knowledge required!
            </p>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div><strong>What you&apos;ll get:</strong> Pre-built templates for common designs — users and orders, inventory, audit logs — plus industrial templates for temperature monitoring, production lines and quality control.</div>
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Lightbulb size={16} color="#67e8f9" /></span>
              Ready-to-Use Templates
            </h3>
            <table className={styles.guideTable}>
              <thead>
                <tr><th>Template</th><th>Fields</th><th>Use Case</th></tr>
              </thead>
              <tbody>
                <tr><td>Temperature Monitoring</td><td>8</td><td>Track temp sensors with alarms</td></tr>
                <tr><td>Production Line</td><td>12</td><td>Monitor assembly metrics</td></tr>
                <tr><td>Quality Control</td><td>10</td><td>Inspection & test results</td></tr>
                <tr><td>Equipment Maintenance</td><td>6</td><td>Log maintenance activities</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  NEW! AI Schema Assistant                             */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-ai">
        <div className={styles.guideSectionTitle}><Bot size={18} color="var(--accent-primary)" /> AI schema assistant</div>
        <div className={styles.guideSectionSub}>Ask questions about your schema and generate tables from a description</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><Bot size={16} color="#d8b4fe" /></span>
              What Can AI Help With?
            </h3>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>1</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Explain data types</div>
                <div className={styles.guideStepDesc}>Ask &quot;What&apos;s the difference between VARCHAR and TEXT?&quot; and get clear answers.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>2</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Design new tables</div>
                <div className={styles.guideStepDesc}>Tell AI what you want to track (e.g., &quot;I need to monitor robot positions&quot;) and it helps create the fields.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>3</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Import schema</div>
                <div className={styles.guideStepDesc}>Pick a saved connection, or paste SQL, JSON documents or another format, and its tables become schema fields.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>4</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Optimize your schema</div>
                <div className={styles.guideStepDesc}>Ask for suggestions on tags, indexes, and data types for better performance.</div>
              </div>
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#064e3b'}}><Lightbulb size={16} color="#6ee7b7" /></span>
              How to Use
            </h3>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div>Click the <strong>Assistant</strong> button in the top bar to open the assistant. It&apos;s like chatting with a database expert!</div>
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  NEW! Team Collaboration                              */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-collab">
        <div className={styles.guideSectionTitle}><Users size={18} color="#06b6d4" /> 👥 Team Collaboration</div>
        <div className={styles.guideSectionSub}>Share schemas with your team and track changes</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Users size={16} color="#60a5fa" /></span>
              Collaboration Features
            </h3>
            <table className={styles.guideTable}>
              <thead>
                <tr><th>Feature</th><th>What It Does</th></tr>
              </thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Share Link</span></td><td>Copy a link that carries the whole PLC model</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>Versions</span></td><td>Save a snapshot of the PLC model and restore it later</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Export</span></td><td>Download the PLC model as a JSON file</td></tr>
              </tbody>
            </table>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Users size={16} color="#67e8f9" /></span>
              Workflow Tip
            </h3>
            <p className={styles.guideText}>
              <strong>Before making big changes:</strong> create a version. If things go wrong, you can always restore from a previous version. 
              Choose <strong>Tools &rarr; Share &amp; collaborate</strong>; <strong>Create New Version</strong> is on its <strong>Versions</strong> tab.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Users size={16} color="#67e8f9" /></span>
              Typing together in a script
            </h3>
            <p className={styles.guideText}>
              When collaboration is on (network mode has it), open a saved script in the SQL Editor and press <strong>Type together</strong>. Everyone who does the same sees one text and can type in it at once; viewers can watch but not type. Nothing is stored until someone presses Save. If your own text differs from the shared one when you join, or after the server restarts, yours is kept in a new tab. Leaving the SQL Editor stops sharing for you; your text stays in the tab.
            </p>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 1: Getting Started                         */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-getting-started">
        <div className={styles.guideSectionTitle}><Compass size={18} color="#3b82f6" /> 1. Getting Started</div>
        <div className={styles.guideSectionSub}>Everything you need to know to start using this tool</div>

        <div className={styles.guideWrapper}>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Info size={16} color="#60a5fa" /></span>
              What is a Schema?
            </h3>
            <p className={styles.guideText}>
              Think of a <strong>schema</strong> like a <strong>blueprint</strong> for a building. Just as an architect draws up plans showing where every room, door, and window goes, a database schema describes the structure of your data — what information you store and how it all fits together.
              <br/><br/>
              A schema is the shape of your data: <strong>tables</strong> (or measurements, in the PLC model) that each hold a set of <strong>columns</strong>. Connect to a live database and the editor loads its real tables and SQL types; work offline and you design the shape first and generate the SQL afterwards.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#064e3b'}}><Layers size={16} color="#6ee7b7" /></span>
              The Main Tabs
            </h3>
            <p className={styles.guideText}>
              The top navigation bar has six tabs. <strong>Learn</strong> holds the lessons and this guide, <strong>Databases</strong> holds live connections, and the other four are below:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr>
                  <th>Tab</th>
                  <th>Icon</th>
                  <th>What It Does</th>
                  <th>When To Use It</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Table Editor</strong></td>
                  <td><TableProperties size={14} /></td>
                  <td>Shows all fields in a spreadsheet. Add/edit/delete rows, set data types, constraints.</td>
                  <td>Use this <strong>90% of the time</strong> — this is your main workspace.</td>
                </tr>
                <tr>
                  <td><strong>Diagram</strong></td>
                  <td><Workflow size={14} /></td>
                  <td>Visual picture of your schema. Shows tables as boxes with fields inside, connected by lines.</td>
                  <td>Use this to <strong>understand relationships</strong> or present to others.</td>
                </tr>
                <tr>
                  <td><strong>SQL Editor</strong></td>
                  <td><Code2 size={14} /></td>
                  <td>Write and validate SQL queries. Has autocomplete and a 13-point validator.</td>
                  <td>Use this when you need to <strong>write actual SQL</strong> or learn the language.</td>
                </tr>
                <tr>
                  <td><strong>Query Builder</strong></td>
                  <td><FileType size={14} /></td>
                  <td>Visual query designer. Pick tables and fields, set conditions — it writes SQL for you.</td>
                  <td>Use this if you <strong>don&apos;t know SQL</strong> yet. It builds queries visually.</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><Zap size={16} color="#d8b4fe" /></span>
              Quick Tips for Beginners
            </h3>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div><strong>Tip:</strong> Press <code>?</code> on your keyboard anytime to see all keyboard shortcuts.</div>
            </div>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div><strong>Tip:</strong> The sidebar lists your tables. Click one to filter the grid to just its columns.</div>
            </div>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div><strong>Tip:</strong> Changes aren&apos;t saved until you click <span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Apply Changes</span> or press <code>Ctrl+S</code>.</div>
            </div>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div><strong>Tip:</strong> Made a mistake? Press <code>Ctrl+Z</code> to undo, or <code>Ctrl+Shift+Z</code> to redo.</div>
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 2: Using the Schema Editor                 */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-schema">
        <div className={styles.guideSectionTitle}><TableProperties size={18} color="#10b981" /> 2. Using the Schema Editor</div>
        <div className={styles.guideSectionSub}>How to add, edit, and organize your data fields</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#064e3b'}}><ArrowRight size={16} color="#6ee7b7" /></span>
              Step-by-Step: Your First Field
            </h3>

            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>1</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Click the &quot;Table Editor&quot; tab</div>
                <div className={styles.guideStepDesc}>This opens the spreadsheet view with all 242 fields already loaded for you.</div>
              </div>
            </div>

            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>2</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Click &quot;Add Row&quot; to create a new field</div>
                <div className={styles.guideStepDesc}>A new empty row appears at the bottom, ready for a column name and type.</div>
              </div>
            </div>

            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>3</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Fill in the field details</div>
                <div className={styles.guideStepDesc}>
                  Click each cell to edit it. The most important columns are:
                  <br/>
                  <span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>FIELD KEY</span> — The name of your data field (e.g., <code>temperature_sensor_1</code>)
                  <br/>
                  <span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>PLC DTYPE</span> — The data type (explained below)
                  <br/>
                  <span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>INFLUXDB</span> — Whether it&apos;s an integer or float
                </div>
              </div>
            </div>

            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>4</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Click &quot;Apply Changes&quot; or press Ctrl+S</div>
                <div className={styles.guideStepDesc}>Your changes are saved. A red dot in the top bar means there are changes still to apply.</div>
              </div>
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><Hash size={16} color="#fdba74" /></span>
              Understanding Data Types
            </h3>
            <p className={styles.guideText}>
              Think of data types as different <strong>containers</strong> for your data. Just like you wouldn&apos;t store milk in a shoebox, each kind of value needs the right container. These are the SQL types you will meet most often:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr><th>Type</th><th>What It Stores</th><th>Example</th></tr>
              </thead>
              <tbody>
                <tr><td><code>INTEGER</code> / <code>BIGINT</code></td><td>Whole numbers — counts, quantities, IDs</td><td><code>order_count</code></td></tr>
                <tr><td><code>DECIMAL(p,s)</code> / <code>NUMERIC</code></td><td>Exact decimals. Use this for money — never a float</td><td><code>price DECIMAL(10,2)</code></td></tr>
                <tr><td><code>REAL</code> / <code>DOUBLE</code></td><td>Approximate decimals — measurements, ratios</td><td><code>temperature_c</code></td></tr>
                <tr><td><code>VARCHAR(n)</code> / <code>TEXT</code></td><td>Text. <code>VARCHAR(n)</code> caps the length; <code>TEXT</code> does not</td><td><code>email VARCHAR(255)</code></td></tr>
                <tr><td><code>BOOLEAN</code></td><td>True / false</td><td><code>is_active</code></td></tr>
                <tr><td><code>DATE</code> / <code>TIMESTAMP</code></td><td>A day, or a precise moment in time</td><td><code>created_at</code></td></tr>
                <tr><td><code>UUID</code></td><td>A globally unique id — safe to generate anywhere</td><td><code>id UUID</code></td></tr>
                <tr><td><code>JSON</code> / <code>JSONB</code></td><td>Nested structures. Handy, but harder to query and index</td><td><code>settings JSONB</code></td></tr>
              </tbody>
            </table>
            <div className={styles.guideTip}>
              <strong>Working with the PLC model instead?</strong> Its register types (<code>u16</code>, <code>f32</code>, <code>bit0-bit15</code>&hellip;) have their own section at the end of this guide.
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><ShieldAlert size={16} color="#60a5fa" /></span>
              Constraints: Rules for Your Data
            </h3>
            <p className={styles.guideText}>
              Constraints are <strong>rules</strong> that tell the database how to handle your data. Think of them like traffic rules for data:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr>
                  <th>Column</th>
                  <th>Full Name</th>
                  <th>What It Does</th>
                  <th>Example</th>
                </tr>
              </thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>PK</span></td><td>Primary Key</td><td>Uniquely identifies each row (like a passport number)</td><td>Check PK checkbox</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>FK</span></td><td>Foreign Key</td><td>Links to another table (like a reference)</td><td>Type <code>users(id)</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>NN</span></td><td>Not Null</td><td>Field can&apos;t be empty (required field)</td><td>Check NN checkbox</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>UQ</span></td><td>Unique</td><td>No two rows can have the same value here</td><td>Check UQ checkbox</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>CHK</span></td><td>Check</td><td>Value must pass a condition (e.g., must be &gt; 0)</td><td>Type <code>&gt; 0</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>AI</span></td><td>Auto-Increment</td><td>Automatically increases (1, 2, 3...) for each new row</td><td>Check AI checkbox</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>TAG</span></td><td>Tag</td><td>Marks a field as indexed for fast searching (InfluxDB)</td><td>Check TAG checkbox</td></tr>
              </tbody>
            </table>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#7f1d1d'}}><Search size={16} color="#fca5a5" /></span>
              Finding &amp; Organizing Rows
            </h3>
            <p className={styles.guideText}>
              When you have 242 fields, finding the right one is important. Here are your tools:
            </p>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}><Search size={12} /></span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Search Box</div>
                <div className={styles.guideStepDesc}>Type in the search bar to filter by column name, type, or description.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}><TableProperties size={12} /></span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Measurement Filter (Sidebar)</div>
                <div className={styles.guideStepDesc}>Click a table in the left sidebar to see only its columns.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}><List size={12} /></span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Sorting &amp; Type Filters</div>
                <div className={styles.guideStepDesc}>Click column headers to sort. Use the &quot;Type&quot; pills (All/Integer/Float) to filter by data type.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}><Share2 size={12} /></span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Multi-Select</div>
                <div className={styles.guideStepDesc}>
                  Hold <code>Ctrl</code> and click to select multiple rows. Hold <code>Shift</code> to select a range.
                  Right-click on any selected row for bulk actions.
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 3: Diagram View                            */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-diagram">
        <div className={styles.guideSectionTitle}><Workflow size={18} color="#8b5cf6" /> 3. Understanding the Diagram</div>
        <div className={styles.guideSectionSub}>See your schema as a visual picture</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><Workflow size={16} color="#d8b4fe" /></span>
              What You&apos;re Looking At
            </h3>
            <p className={styles.guideText}>
              The Diagram tab shows each table as a <strong>box</strong> with its fields listed inside. Lines between boxes show <strong>relationships</strong> (foreign keys connecting one table to another).
              <br/><br/>
              You can drag boxes to rearrange them, zoom in/out with your mouse wheel, and pan by clicking and dragging on empty space.
              <br/><br/>
              A diagram of one schema shows a link to another schema&apos;s table as an orange line to a small dashed card named <code>schema.table</code>. Choose that schema in the schema list to see the table&apos;s columns.
            </p>
            <div className={styles.guideTip}>
              <Info size={14} /> The Diagram tab has <strong>two lanes</strong>, exactly like the Table Editor.
              <strong> Database ERD</strong> draws whichever database you are connected to; <strong>PLC model</strong>
              draws the register model. Connected? You land on the ERD.
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Layers size={16} color="#67e8f9" /></span>
              Reading a real database diagram
            </h3>
            <p className={styles.guideText}>
              A diagram of five tables is a picture. A diagram of two hundred is a wall — so the first control to
              reach for is the <strong>detail level</strong>, which decides how much of each table is drawn:
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Level</th><th>Shows</th><th>Use it to</th></tr></thead>
              <tbody>
                <tr><td><strong>All</strong></td><td>Every column with its type</td><td>Work on one corner of the schema in detail</td></tr>
                <tr><td><strong>Keys</strong></td><td>Only primary, foreign and unique key columns</td><td>Follow how tables connect without the noise</td></tr>
                <tr><td><strong>Entity</strong></td><td>Table names only</td><td>See the shape of a large schema on one screen</td></tr>
              </tbody>
            </table>
            <p className={styles.guideText}>
              Switching level re-packs the whole diagram and re-frames it, so the picture stays filled rather than
              leaving holes where the columns used to be.
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Control</th><th>What it does</th></tr></thead>
              <tbody>
                <tr><td><strong>Search</strong></td><td>Finds a table <em>or a column</em> — type <code>customer_id</code> to light up every table that has one, with the matching row highlighted</td></tr>
                <tr><td><strong>Views</strong></td><td>Save a subset of tables as a named view, so a big schema becomes several small readable diagrams</td></tr>
                <tr><td><strong>Add note</strong></td><td>Stick a coloured note on the canvas — it is saved and exported with the diagram</td></tr>
                <tr><td><strong>Colour tags</strong></td><td>Select a table to tint it, for grouping by area or ownership</td></tr>
                <tr><td><strong>Relationship</strong></td><td>Declare a <em>virtual</em> foreign key the database does not enforce, so an undeclared link still draws</td></tr>
                <tr><td><strong>New table</strong> / double-click</td><td>Create or edit a table from the diagram; the DDL is shown before anything runs</td></tr>
                <tr><td><strong>Export</strong></td><td>PNG or a self-contained SVG, with the notes and colours included</td></tr>
                <tr><td><strong>Lock</strong></td><td>Freeze the positions so a stray drag cannot disturb a layout you like</td></tr>
              </tbody>
            </table>
            <div className={styles.guideTip}>
              <Info size={14} /> Positions are remembered per database and schema, so a layout you arranged is still
              there next time. The wand button re-runs the automatic layout if you want to start over.
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><Smartphone size={16} color="#d8b4fe" /></span>
              4 Paradigm Views
            </h3>
            <p className={styles.guideText}>
              Use the dropdown at the top of the Diagram to switch between 4 different visual styles:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr>
                  <th>Mode</th>
                  <th>Looks Like</th>
                  <th>Best For</th>
                </tr>
              </thead>
              <tbody>
                <tr><td><strong>ERD (Relational)</strong></td><td>Boxes with rows, connected by FK lines</td><td>Traditional database design</td></tr>
                <tr><td><strong>Graph (Neo4j)</strong></td><td>Colored circles with connection arrows</td><td>Showing how data flows between systems</td></tr>
                <tr><td><strong>Document (Mongo)</strong></td><td>JSON code blocks</td><td>Understanding the data in NoSQL format</td></tr>
                <tr><td><strong>Time-Series (TSDB)</strong></td><td>Line protocol format</td><td>Seeing how data gets ingested into InfluxDB</td></tr>
              </tbody>
            </table>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><ExternalLink size={16} color="#d8b4fe" /></span>
              Creating Relationships (FK Drag)
            </h3>
            <p className={styles.guideText}>
              In the <strong>PLC model</strong> diagram, each field has a small <strong>port handle</strong> (a tiny circle on the right edge). Drag from one field&apos;s port to another field to create a <strong>foreign key relationship</strong>. The tool auto-fills the FK column in the table editor for you!
            </p>
            <p className={styles.guideText}>
              On the <strong>Database ERD</strong>, drag from a column&apos;s handle to a column of another table, or use the <strong>Relationship</strong> button. This adds a <strong>virtual relationship</strong>: the app draws it and follows it in the data grid, and nothing is changed in the database.
            </p>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 4: SQL Editor                              */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-sql">
        <div className={styles.guideSectionTitle}><Code2 size={18} color="#f59e0b" /> 4. Writing SQL</div>
        <div className={styles.guideSectionSub}>Structured Query Language — the language databases speak</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><Code2 size={16} color="#fdba74" /></span>
              What is SQL?
            </h3>
            <p className={styles.guideText}>
              SQL (Structured Query Language) is how you <strong>talk to databases</strong>. Think of it like giving commands:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr>
                  <th>Command</th>
                  <th>Meaning</th>
                  <th>Example</th>
                </tr>
              </thead>
              <tbody>
                <tr><td><code>SELECT</code></td><td>Read/fetch data</td><td><code>SELECT * FROM plc_heartbeat</code> — &quot;Show me everything in this table&quot;</td></tr>
                <tr><td><code>INSERT</code></td><td>Add new data</td><td><code>INSERT INTO plc_heartbeat VALUES (...)</code> — &quot;Add a new row&quot;</td></tr>
                <tr><td><code>UPDATE</code></td><td>Change existing data</td><td><code>UPDATE plc_heartbeat SET ...</code> — &quot;Change some values&quot;</td></tr>
                <tr><td><code>DELETE</code></td><td>Remove data</td><td><code>DELETE FROM plc_heartbeat WHERE ...</code> — &quot;Remove specific rows&quot;</td></tr>
              </tbody>
            </table>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><Lightbulb size={16} color="#fdba74" /></span>
              Using the SQL Editor
            </h3>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>1</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Type or paste SQL in the left pane</div>
                <div className={styles.guideStepDesc}>The editor has <strong>autocomplete</strong> — start typing and suggestions pop up. Hit <code>Tab</code> or <code>Enter</code> to select one.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>2</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Click &quot;Load SQL Template&quot; for a head start</div>
                <div className={styles.guideStepDesc}>Pick from templates like &quot;CREATE VIEW&quot; or &quot;INSERT PROCEDURE&quot; to see real SQL examples.</div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>3</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Click &quot;Validate Syntax&quot; or &quot;Format&quot;</div>
                <div className={styles.guideStepDesc}>
                  <strong>Validate</strong> runs 13 checks (unbalanced parentheses, missing clauses, unknown tables, etc.)
                  <br/>
                  <strong>Format</strong> indents and capitalizes your SQL to make it readable.
                </div>
              </div>
            </div>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum}>4</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle}>Moving a query to another database?</div>
                <div className={styles.guideStepDesc}>
                  Press <strong>Translate</strong> above the editor and pick the database you need. It answers at once for every engine in the list, also for those without SQL: MongoDB, Elasticsearch, OpenSearch, Neo4j, Cassandra, Redis, InfluxDB, Prometheus, VictoriaMetrics, Graphite and OpenTSDB, in both directions and from one to the other. What an engine cannot do, such as a join in Elasticsearch, is refused by name. From one engine without SQL to another it helps most into MongoDB, Neo4j and Elasticsearch. PromQL, Graphite and OpenTSDB queries are not translated to Redis or Cassandra, nor Graphite and OpenTSDB queries to Elasticsearch, Neo4j or InfluxDB, nor Graphite to OpenTSDB; translate to PostgreSQL to see them as SQL. Notes under the result name the parts it is not sure of, but read all of it: a translation can still be wrong. The AI assistant can try what was refused, which needs an API key. With an InfluxDB 3 connection it writes SQL for InfluxDB and reads the SQL in the editor as SQL; for InfluxDB 1 and 2 it writes InfluxQL. Nothing is run: open the result in a new tab, read it, then run it yourself.
                </div>
              </div>
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><FileType size={16} color="#fdba74" /></span>
              Visual Query Builder (No SQL Needed!)
            </h3>
            <p className={styles.guideText}>
              Don&apos;t know SQL yet? Use the <strong>Query Builder</strong> tab. Pick tables from the left, then configure fields in a visual spreadsheet:
            </p>
            <div className={styles.guideTip}>
              <Lightbulb size={16} />
              <div>
                <strong>How it works:</strong> Check boxes for the fields you want. Set &quot;Criteria&quot; for filters (e.g., <code>&gt; 100</code>). 
                Pick &quot;Sort&quot; order. The SQL is auto-generated on the right panel. 
                Click <strong>Copy</strong> to use the SQL elsewhere.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 5: Exporting                               */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-export">
        <div className={styles.guideSectionTitle}><Share2 size={18} color="#06b6d4" /> 5. Exporting Your Schema</div>
        <div className={styles.guideSectionSub}>Share your schema with any database system</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Share2 size={16} color="#67e8f9" /></span>
              12 Export Formats
            </h3>
            <p className={styles.guideText}>
              Your schema isn&apos;t locked into this tool. Export it to <strong>any database format</strong> with one click:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr>
                  <th>Export Format</th>
                  <th>Best For</th>
                  <th>File Extension</th>
                </tr>
              </thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>TSDB (LP)</span></td><td>InfluxDB — time series database</td><td><code>.lp</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>PostgreSQL</span></td><td>Popular open-source relational DB</td><td><code>.sql</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>MySQL</span></td><td>Most common web database</td><td><code>.sql</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>SQLite</span></td><td>Embedded/lightweight database</td><td><code>.sql</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>MS SQL Server</span></td><td>Microsoft enterprise database</td><td><code>.sql</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>ClickHouse</span></td><td>Columnar analytics database</td><td><code>.sql</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>Vector DB</span></td><td>AI/ML vector search databases</td><td><code>.json</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>MongoDB</span></td><td>NoSQL document store</td><td><code>.js</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Neo4j (Cypher)</span></td><td>Graph database queries</td><td><code>.cypher</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>Redis</span></td><td>Key-value cache/store</td><td><code>.redis</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>Cassandra (CQL)</span></td><td>Wide-column distributed database</td><td><code>.cql</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>MQTT Topics</span></td><td>IoT message broker topics</td><td><code>.txt</code></td></tr>
              </tbody>
            </table>
            <p className={styles.guideText} style={{marginTop: 12}}>
              Those export the <strong>schema</strong> — the shape of the data. To export the <strong>rows</strong>
              themselves, use the Export menu in the data grid or on a query result:
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Row format</th><th>Best for</th><th>File</th></tr></thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>CSV</span></td><td>Spreadsheets and almost every other tool</td><td><code>.csv</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>JSON</span></td><td>Scripts and APIs</td><td><code>.json</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>Excel</span></td><td>Opening straight in Excel or LibreOffice</td><td><code>.xls</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>XML</span></td><td>Systems that speak XML; nulls are marked, not blanked</td><td><code>.xml</code></td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>Parquet</span></td><td>Analytics — DuckDB, Spark and pandas read it natively, and it stays small</td><td><code>.parquet</code></td></tr>
              </tbody>
            </table>
            <p className={styles.guideText} style={{marginTop: 12}}>
              For the PLC model, click <strong>Export / Import</strong> in the Table Editor and pick a format.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><FileText size={16} color="#67e8f9" /></span>
              HTML Documentation
            </h3>
            <p className={styles.guideText}>
              For the PLC model, choose <strong>Tools &rarr; Generate docs</strong>; for a connected database, <strong>Databases &rarr; More &rarr; Export docs (HTML)</strong>. You get an HTML documentation page of the whole schema.
              It includes a table of contents, field lists, constraints, and metadata — perfect for sharing with your team!
            </p>
          </div>
        </div>
      </div>


      {/* ════════════════════════════════════════════════════ */}
      {/*  6. Learn SQL from zero                              */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-learn">
        <div className={styles.guideSectionTitle}><GraduationCap size={18} color="#22d3ee" /> 6. Learn SQL From Zero</div>
        <div className={styles.guideSectionSub}>81 lessons, ten tracks, every answer checked against a real database</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><GraduationCap size={16} color="#67e8f9" /></span>
              You do not need to know anything to start
            </h3>
            <p className={styles.guideText}>
              Open the <strong>Learn</strong> tab. The first lesson explains what a database even is — not what SELECT
              does, but what the thing in front of you actually is. From there each lesson gives you an idea, a task,
              and a box to write real SQL in. Press <strong>Run</strong> and it is checked instantly against a real
              database: not by matching your text, but by comparing the rows you got against the rows the answer
              produces. Two different correct queries both pass.
            </p>
            <p className={styles.guideText}>
              Stuck? <strong>Show hint</strong> gives three escalating nudges — a direction, then the method, then
              nearly the answer. <strong>Show solution</strong> is always there, and using it is not cheating; reading
              a worked answer and then retyping it is how most people actually learn this.
            </p>
            <div className={styles.guideTip}>
              <Info size={14} /> Nothing you write in Learn can touch your own data. Read lessons run against a small
              teaching database opened read-only, and the lessons that teach INSERT, UPDATE or DDL run on a private
              throwaway copy that is rebuilt fresh every single time you press Run.
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><List size={16} color="#93c5fd" /></span>
              The ten tracks, in order
            </h3>
            <p className={styles.guideText}>
              They are meant to be taken top to bottom. Each one assumes only what came before it.
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Track</th><th>Lessons</th><th>What you can do at the end of it</th></tr></thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Foundations</span></td><td>10</td><td>Read a query and know what will come back. Tables, types, NULL, and how to read an error message.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Beginner</span></td><td>14</td><td>SELECT, WHERE, ORDER BY, LIMIT, COUNT, GROUP BY and your first JOIN.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Querying</span></td><td>13</td><td>Filter and shape any single table: ranges, sets, patterns, custom sort order, text and date handling.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Intermediate</span></td><td>8</td><td>LEFT JOIN, COALESCE, CASE, string and date functions, UNION, correlated subqueries.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>Aggregation</span></td><td>8</td><td>The three COUNTs, conditional aggregation, percentages, window functions and CTEs.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>Relationships</span></td><td>6</td><td>Keys, every join type, self joins, set operations, and finding what is <em>missing</em>.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>Advanced</span></td><td>6</td><td>CTEs, ROW_NUMBER, RANK, running totals, partitioned averages.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>Design</span></td><td>5</td><td>Normal forms, when duplicating data is <em>correct</em>, constraints, and what an index really costs.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>Operations</span></td><td>4</td><td>Transactions, ROLLBACK as a safety net, reading a query plan, and SQL injection.</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>Hands-on</span></td><td>7</td><td>Write for real: INSERT, UPDATE, DELETE, CREATE TABLE, ALTER, indexes, transactions.</td></tr>
              </tbody>
            </table>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><Lightbulb size={16} color="#d8b4fe" /></span>
              What each lesson gives you
            </h3>
            <table className={styles.guideTable}>
              <thead><tr><th>Part</th><th>What it is for</th></tr></thead>
              <tbody>
                <tr><td><strong>Concept</strong></td><td>The teaching. Written for somebody who has not done the earlier lessons, so every term is defined where it appears.</td></tr>
                <tr><td><strong>Why this matters</strong></td><td>One sentence on where this shows up in real work — the reason to remember it.</td></tr>
                <tr><td><strong>In other tools</strong></td><td>How the same idea looks in DBeaver, DataGrip, pgAdmin or Valentina, so the skill travels.</td></tr>
                <tr><td><strong>Your task</strong></td><td>One concrete thing to write, precise about which columns should come back.</td></tr>
                <tr><td><strong>Hints</strong></td><td>Three, escalating. Take the smallest one that unsticks you.</td></tr>
              </tbody>
            </table>
            <p className={styles.guideText}>
              Beyond the lessons the Learn tab also holds <strong>concept explainers</strong> (keys, joins, indexes,
              normalization, ACID), a <strong>SQL cheat sheet</strong>, per-track <strong>quizzes</strong>, a{' '}
              <strong>Review</strong> list that remembers what you got wrong, and <strong>Practice</strong>, where you
              can point the same exercises at a database file of your own.
            </p>
            <div className={styles.guideTip}>
              <ShieldAlert size={14} /> Every answer in the course is executed against the teaching database by the test
              suite. If a lesson&apos;s SQL ever stopped running, the build fails — so a wrong answer is your mistake to
              find, never the course&apos;s.
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  7. Connecting to a live database                    */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-connect">
        <div className={styles.guideSectionTitle}><Plug size={18} color="#22c55e" /> 7. Connecting to a Live Database</div>
        <div className={styles.guideSectionSub}>Read, edit and document a database that already exists</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#14532d'}}><Database size={16} color="#86efac" /></span>
              What you can connect to
            </h3>
            <p className={styles.guideText}>
              Open <strong>Databases &rarr; New connection</strong>, pick an engine, fill in the details and press
              <strong> Test</strong> before saving. Two entries are worth knowing about:
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Engine</th><th>What it is</th><th>What you enter</th></tr></thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>PostgreSQL family</span></td><td>Postgres, CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora</td><td>Host, port, database, user</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>MySQL family</span></td><td>MySQL, MariaDB, Aurora MySQL</td><td>Host, port, database, user</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeRed}`}>SQL Server</span></td><td>SQL Server, Azure Synapse</td><td>Host, port, database, user</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>SQLite</span></td><td>A single database file on disk</td><td>A file path, typed or picked with <strong>Browse…</strong> — no host or port</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>DuckDB</span></td><td>SQLite&apos;s analytical cousin: a file, but built for large scans and aggregates</td><td>A file path, or blank for an in-memory scratch database</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>ODBC</span></td><td>Anything with a driver installed — DB2, Informix, Teradata, Sybase, SAP HANA, Firebird, Access, Excel, CSV</td><td>A DSN name or a full connection string</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>JDBC</span></td><td>Anything with a Java driver <code>.jar</code> — Db2, Informix, Teradata, Sybase, SAP HANA, Vertica, Trino, Hive, Firebird</td><td>A <code>jdbc:</code> URL and the driver jar file(s)</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Oracle, MongoDB</span></td><td>Oracle, and MongoDB with its collections shown as tables</td><td>Host, port, service/database</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Time series</span></td><td>QuestDB, TimescaleDB, InfluxDB, Prometheus, VictoriaMetrics, GreptimeDB, Graphite, OpenTSDB</td><td>Host, port, and a user or token if the server asks for one</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>NoSQL</span></td><td>Redis, Elasticsearch, OpenSearch, Cassandra, Neo4j</td><td>Host, port, user</td></tr>
              </tbody>
            </table>
            <div className={styles.guideTip}>
              <ShieldAlert size={14} /> <strong>ODBC and bitness:</strong> a 64-bit application cannot load a 32-bit
              driver. If a driver &ldquo;is not found&rdquo; even though you can see it in the ODBC panel, that mismatch
              is almost always why — the connection test says so explicitly.
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><Plug size={16} color="#d8b4fe" /></span>
              ODBC or JDBC: reaching a database with no native driver
            </h3>
            <p className={styles.guideText}>
              The engines above cover most databases directly. For everything else there are two escape hatches, and
              between them they reach essentially any database that exists. They differ only in the kind of driver
              they load:
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th></th><th>ODBC</th><th>JDBC</th></tr></thead>
              <tbody>
                <tr><td><strong>Driver format</strong></td><td>Installed system-wide, listed in the ODBC panel</td><td>A <code>.jar</code> file you download and point at</td></tr>
                <tr><td><strong>Needs</strong></td><td>Nothing extra on Windows; unixODBC on Linux/macOS</td><td>A Java runtime (Java 8 or newer) on the machine running the server</td></tr>
                <tr><td><strong>You enter</strong></td><td>A DSN name, or a full connection string</td><td>A <code>jdbc:</code> URL, plus the driver jar path(s)</td></tr>
                <tr><td><strong>Best when</strong></td><td>The driver is already installed, or it is a file source (Excel, Access, CSV)</td><td>The vendor ships a jar, or you need the exact driver a Java shop already uses</td></tr>
              </tbody>
            </table>
            <p className={styles.guideText}>
              A JDBC connection needs three things. The <strong>URL</strong> always starts with <code>jdbc:</code> and its
              shape is decided by the driver — for example{' '}
              <code>jdbc:db2://host:50000/SAMPLE</code> or <code>jdbc:sqlite:/path/to/file.db</code>. The{' '}
              <strong>driver jar</strong> is the file you downloaded from the vendor; give the full path, and separate
              several with <code>;</code> or a new line. The <strong>driver class</strong> is almost always detected
              automatically, so leave it blank unless the jar does not declare one.
            </p>
            <div className={styles.guideTip}>
              <Info size={14} /> <strong>If a driver needs a friend:</strong> many jars depend on a second one (a logging
              library, a compression library, an authentication library). If that is missing you get an error naming the
              exact class it could not find — add that jar to the list and try again. A missing <code>jdbc:</code>{' '}
              prefix on the URL is the other common mistake, and it is reported plainly.
            </div>
            <p className={styles.guideText}>
              Nothing here hard-codes a driver, which is the point: a driver this tool has never heard of works the same
              as one it ships with.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Network size={16} color="#93c5fd" /></span>
              Reaching a database you cannot dial directly
            </h3>
            <p className={styles.guideText}>
              Databases usually sit behind something. Both routes are set per connection, and both are tested the moment
              you press Test — you never discover the tunnel is broken halfway through a query.
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Route</th><th>Use it when</th><th>You provide</th></tr></thead>
              <tbody>
                <tr><td><strong>SSH tunnel</strong></td><td>The database is only reachable from a bastion/jump host</td><td>Bastion host, user, and a password or private key</td></tr>
                <tr><td><strong>Proxy</strong></td><td>Your network requires SOCKS5, SOCKS4 or an HTTP proxy</td><td>Proxy type, host, port, optional user and password</td></tr>
              </tbody>
            </table>
            <p className={styles.guideText}>
              If both are configured the SSH tunnel wins — the bastion is the outer hop. When a hop fails, the error names
              <em> which</em> hop failed, so you are never sent to check a database that was never contacted.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#7f1d1d'}}><ShieldAlert size={16} color="#fca5a5" /></span>
              Marking production
            </h3>
            <p className={styles.guideText}>
              A connection can be tagged <strong>Development</strong>, <strong>Staging</strong> or <strong>Production</strong>.
              Only a production tag changes behaviour: anything schema-changing or destructive asks you to type the
              connection name first. Dev and staging are never interrupted — a prompt everyone clicks through is a prompt
              that has stopped working. That covers users and privileges, views, routines and sequences,
              database comments, MongoDB collections and Redis keys, ending a session, copying tables into the connection
              and committing in the script debugger.
            </p>
            <div className={styles.guideTip}>
              <Info size={14} /> Writes are refused entirely unless the server was started in write mode
              (<code>ALLOW_DB_WRITES=1</code>). If you see &ldquo;read-only mode&rdquo;, that is the switch it means.
            </div>
            <p className={styles.guideText}>
              <strong>Windows sign-in.</strong> To sign in with your Windows account to SQL Server or PostgreSQL, press <strong>Use Windows sign-in (ODBC)</strong> in the connection form; PostgreSQL needs the PostgreSQL ODBC driver. In network mode, ODBC and JDBC connections that could sign in as the account running the server (Windows sign-in, a data source name, a PostgreSQL driver or no password) are refused.
            </p>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  8. Working with data                                */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-data">
        <div className={styles.guideSectionTitle}><TableProperties size={18} color="#f59e0b" /> 8. Working With Data</div>
        <div className={styles.guideSectionSub}>Browsing, filtering and editing the rows themselves</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><Columns3 size={16} color="#fdba74" /></span>
              The grid
            </h3>
            <p className={styles.guideText}>
              Open a table&apos;s rows with <strong>Browse data</strong> in the Table Editor — or right-click it in the
              Databases explorer and choose <strong>View data</strong>. Rows load in chunks as you scroll, so a
              million-row table opens as fast as a small one.
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Control</th><th>What it does</th></tr></thead>
              <tbody>
                <tr><td><strong>Edit a cell</strong></td><td>Double-click it</td></tr>
                <tr><td><strong>Copy cells</strong></td><td>Click, Shift+click or drag to mark a block, or click a row number to mark the row; then Ctrl+C, <strong>Copy cells</strong> or <strong>Copy with headers</strong></td></tr>
                <tr><td><strong>Foreign keys</strong></td><td>The arrow button beside a value opens the row it points at</td></tr>
                <tr><td><strong>Filter row</strong></td><td>Type under a column heading to filter; text columns match anywhere, numbers match exactly</td></tr>
                <tr><td><strong>Filters</strong> menu</td><td>Save the current filters (and sort) under a name and recall them later — per table, per connection</td></tr>
                <tr><td><strong>Columns</strong> menu</td><td>Show, hide and reorder columns; save that arrangement as a named layout</td></tr>
                <tr><td><strong>Select + Set column</strong></td><td>Tick rows, then set one column to the same value on all of them at once</td></tr>
                <tr><td><strong>Txn</strong></td><td>Manual-commit mode: every edit stays private inside one transaction until you Commit or Roll back</td></tr>
                <tr><td><strong>Export</strong></td><td>CSV, JSON, Excel, XML or Parquet — Parquet is the columnar format DuckDB, Spark and pandas read natively</td></tr>
              </tbody>
            </table>
            <div className={styles.guideTip}>
              <Info size={14} /> A table with no primary key is read-only: without one there is no safe way to say
              <em> which</em> row an edit belongs to.
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#3b0764'}}><ClipboardList size={16} color="#d8b4fe" /></span>
              Form view — one record at a time
            </h3>
            <p className={styles.guideText}>
              Switch the grid to <strong>Form</strong> for data entry. Each column becomes the control that fits it —
              a date picker for dates, a checkbox for booleans, a number box for numbers, a lookup list for foreign keys —
              and you move through records with the arrows.
            </p>
            <p className={styles.guideText}>
              Press <strong>Design</strong> to change the form: hide fields you never fill in, rename labels to the words
              your team uses, change a control, and set a field to half or full width. Save it under a name and a table can
              have several forms — an &ldquo;Entry&rdquo; form and a &ldquo;Review&rdquo; form — without touching the schema.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Map size={16} color="#67e8f9" /></span>
              Big values and spatial columns
            </h3>
            <p className={styles.guideText}>
              Click the expand icon in a cell to open the value viewer. It recognises what it is looking at:
              JSON is formatted, XML is indented, images are shown, binary gets a hex dump, and a
              <strong> geometry column is drawn</strong> — points, lines and polygons, whether the database returned
              WKB hex (what PostGIS gives you by default), WKT or GeoJSON. When the coordinates can be longitude and latitude,
              <strong> Show on map</strong> draws the shape over an outline map held on this computer. A file loaded into a cell can be up to 25 MB.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><Zap size={16} color="#fdba74" /></span>
              The visual query builder
            </h3>
            <p className={styles.guideText}>
              <strong>Query Builder</strong> writes SQL for you: add tables, accept the foreign-key joins it suggests,
              tick columns, add conditions. The SQL appears as you build, so it doubles as a way to learn what you are asking for.
            </p>
            <p className={styles.guideText}>
              The switch at the top of the builder changes the kind of statement:
              <strong> SELECT</strong> reads, and <strong>INSERT</strong>, <strong>UPDATE</strong> and <strong>DELETE</strong> write.
              A write always shows you the statement first and asks before it runs.
            </p>
            <div className={styles.guideTip}>
              <ShieldAlert size={14} /> An UPDATE or DELETE with no WHERE clause is refused outright — it would touch
              every row. Tick <strong>Affect all rows</strong> only when that is genuinely what you mean.
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  9. Reports, labels and barcodes                     */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-reports">
        <div className={styles.guideSectionTitle}><Printer size={18} color="#ec4899" /> 9. Reports, Labels &amp; Barcodes</div>
        <div className={styles.guideSectionSub}>Turn rows into something you can print, file or stick on a shelf</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#500724'}}><FileText size={16} color="#f9a8d4" /></span>
              Building a report
            </h3>
            <p className={styles.guideText}>
              Press <strong>Report</strong> in the data grid or on a query result. Choose the columns, give it a title,
              and shape it:
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Option</th><th>What it gives you</th></tr></thead>
              <tbody>
                <tr><td><strong>Group by</strong></td><td>A heading and row count per group, plus a subtotal for every column you total</td></tr>
                <tr><td><strong>Then by</strong></td><td>More group levels under the first</td></tr>
                <tr><td><strong>Calculated field</strong></td><td>A column worked out from others; each <code>:name</code> in it gets a box for its value</td></tr>
                <tr><td><strong>Total</strong> (per column)</td><td>Sum, average, minimum, maximum or a count of filled cells — shown per group and as a grand total</td></tr>
                <tr><td><strong>Table / Labels</strong></td><td>Rows in a grid, or one card per row for labels, tags and badges</td></tr>
                <tr><td><strong>Page</strong></td><td>A4, Letter or A5, portrait or landscape — applied to the printed page, not just the screen</td></tr>
              </tbody>
            </table>
            <p className={styles.guideText}>
              What you see in the preview <em>is</em> the finished document, so nothing changes between the screen and the
              printer. Use <strong>Print / Save as PDF</strong> for a PDF, or <strong>Download HTML</strong> for a single
              self-contained file that opens anywhere, offline, forever.
            </p>
            <p className={styles.guideText}>
              <strong>Sub-reports.</strong> Press <strong>Design layout</strong>, add a <strong>Sub-report</strong> band
              and name its two link fields, for example the report&apos;s <code>id</code> and the sub-report&apos;s{' '}
              <code>customer_id</code>. Under <strong>Data source</strong>, set <strong>Rows go to</strong> to that
              sub-report and run a second query. Its rows print under each report row they match; a sub-report header and
              footer can hold captions and totals for them. A saved layout keeps the bands and links, not the queries.
            </p>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Barcode size={16} color="#93c5fd" /></span>
              Barcodes
            </h3>
            <p className={styles.guideText}>
              Pick a column under <strong>Barcode</strong> and every row gets a scannable symbol — in a table it becomes
              its own column, on a label it sits under the text. Which symbology you choose decides what the column may contain:
            </p>
            <table className={styles.guideTable}>
              <thead><tr><th>Symbology</th><th>Accepts</th><th>Typical use</th></tr></thead>
              <tbody>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Code 128</span></td><td>Any printable ASCII</td><td>Asset tags, part numbers, shelf labels</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeBlue}`}>Code 39</span></td><td>A&ndash;Z, 0&ndash;9 and <code>- . $ / + %</code></td><td>Older industrial and logistics scanners</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>EAN-13</span></td><td>13 digits including the check digit</td><td>Retail products</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>UPC-A</span></td><td>12 digits</td><td>Retail, North America</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgeOrange}`}>ITF-14</span></td><td>14 digits</td><td>Shipping cartons</td></tr>
                <tr><td><span className={`${styles.guideBadge} ${styles.guideBadgePurple}`}>QR code</span></td><td>Any text, including URLs</td><td>Anything a phone should be able to scan</td></tr>
              </tbody>
            </table>
            <div className={styles.guideTip}>
              <Info size={14} /> A value the chosen symbology cannot carry prints as &ldquo;—&rdquo; rather than as a
              barcode that looks fine and scans as nothing. If a whole column comes out that way, the symbology is the
              wrong one for that data.
            </div>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 10: Keyboard Shortcuts                      */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection}>
        <div className={styles.guideSectionTitle}><Zap size={18} color="#f59e0b" /> 10. Keyboard Shortcuts</div>
        <div className={styles.guideSectionSub}>Speed up your workflow</div>
        <div className={styles.guideBlock}>
          <table className={styles.guideTable}>
            <thead>
              <tr>
                <th>Shortcut</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              <tr><td><code>Ctrl + S</code></td><td>Save / Apply changes</td></tr>
              <tr><td><code>Ctrl + Z</code></td><td>Undo last action</td></tr>
              <tr><td><code>Ctrl + Shift + Z</code></td><td>Redo last action</td></tr>
              <tr><td><code>Ctrl + Y</code></td><td>Redo last action (alternative)</td></tr>
              <tr><td><code>Ctrl + Click</code></td><td>Multi-select rows</td></tr>
              <tr><td><code>Shift + Click</code></td><td>Range-select rows</td></tr>
              <tr><td><code>Right-click</code></td><td>Context menu (duplicate/delete)</td></tr>
              <tr><td><code>Esc</code></td><td>Close modal / dialog</td></tr>
              <tr><td><code>?</code></td><td>Show this shortcuts reference</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 7: Troubleshooting                         */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection}>
        <div className={styles.guideSectionTitle}><ShieldAlert size={18} color="#ef4444" /> 11. Common Issues &amp; Troubleshooting</div>
        <div className={styles.guideSectionSub}>Common problems and how to fix them</div>
        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum} style={{background:'#7f1d1d', color:'#fca5a5'}}>!</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle} style={{color:'#fca5a5'}}>&quot;Warning: X Overlap(s) Detected!&quot;</div>
                <div className={styles.guideStepDesc}>
                  Two fields are claiming the same memory register. This applies to the PLC model only —
                  see <a className={styles.guideQuickLink} href="#gs-plc">The PLC / InfluxDB Model</a> for how to read and fix it.
                </div>
              </div>
            </div>
            <hr className={styles.guideDivider} />
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum} style={{background:'#7f1d1d', color:'#fca5a5'}}>!</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle} style={{color:'#fca5a5'}}>&quot;Unsaved changes will be lost&quot; warning</div>
                <div className={styles.guideStepDesc}>
                  If you try to leave the page with unsaved changes, your browser warns you. Click <span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Apply Changes</span> or press <code>Ctrl+S</code> before closing to dismiss this.
                </div>
              </div>
            </div>
            <hr className={styles.guideDivider} />
            <div className={styles.guideStep}>
              <span className={styles.guideStepNum} style={{background:'#7f1d1d', color:'#fca5a5'}}>!</span>
              <div className={styles.guideStepContent}>
                <div className={styles.guideStepTitle} style={{color:'#fca5a5'}}>My changes disappeared</div>
                <div className={styles.guideStepDesc}>
                  Check the <strong>status bar</strong> at the bottom of the table editor. If it shows &quot;Unsaved&quot; in amber, your changes haven&apos;t been persisted yet. Click <span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Apply Changes</span> or wait 30 seconds for auto-save.
                  <br/>
                  All data is stored in your browser&apos;s local storage — clearing your browser data will reset everything.
                </div>
              </div>
            </div>
          </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><RefreshCcw size={16} color="#67e8f9" /></span>
              Reset &amp; Recovery
            </h3>
            <p className={styles.guideText}>
              If you want to start fresh, use the <strong>Import</strong> feature with &quot;Replace&quot; mode to load a clean copy. 
              You can also export your current work as JSON first (backup!), then re-import later. 
              The <strong>Discard Changes</strong> button reverts to the last saved state.
            </p>
          </div>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════ */}
      {/*  SECTION 8: Glossary                                */}
      {/* ════════════════════════════════════════════════════ */}


      <div className={styles.guideSection} id="gs-glossary">
        <div className={styles.guideSectionTitle}><BookOpen size={18} color="#ec4899" /> 12. Glossary — Plain English Definitions</div>
        <div className={styles.guideSectionSub}>No jargon. Just clear, simple explanations.</div>
        <div className={styles.guideBlock}>
          <div className={styles.guideGlossaryGrid}>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Schema</span>
              <span className={styles.guideGlossaryDef}>A blueprint or map of how your data is organized — like a table of contents for a database.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Measurement</span>
              <span className={styles.guideGlossaryDef}>A group of related fields — the PLC model's name for what SQL calls a table and MongoDB calls a collection.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Field</span>
              <span className={styles.guideGlossaryDef}>A single piece of data — a column. Example: <code>email</code>, or <code>PLC_PC_HeartBeat</code> in the PLC model.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Register</span>
              <span className={styles.guideGlossaryDef}><em>PLC model.</em> A memory location in a PLC where a value is stored — like a numbered mailbox. Example: <code>D3100</code>.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Data Type (DTYPE)</span>
              <span className={styles.guideGlossaryDef}>The &quot;shape&quot; of a value — a whole number (<code>INTEGER</code>), text (<code>VARCHAR</code>), an exact decimal (<code>DECIMAL</code>), a date, or true/false.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Primary Key (PK)</span>
              <span className={styles.guideGlossaryDef}>A special field that uniquely identifies each row — like a passport number. No two rows can share the same PK.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Foreign Key (FK)</span>
              <span className={styles.guideGlossaryDef}>A field that links to another table&apos;s primary key — like saying &quot;this order belongs to customer #42.&quot;</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>SQL</span>
              <span className={styles.guideGlossaryDef}>The language used to talk to databases. Pronounced &quot;sequel&quot; or &quot;ess-cue-ell.&quot; Short for Structured Query Language.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>InfluxDB</span>
              <span className={styles.guideGlossaryDef}><em>PLC model.</em> A database built for time-stamped data, such as sensor readings arriving every second. Ingests Line Protocol.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Line Protocol (LP)</span>
              <span className={styles.guideGlossaryDef}><em>PLC model.</em> The format InfluxDB ingests. Looks like: <code>measurement,tag=val field=0.0 timestamp</code>.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Paradigm</span>
              <span className={styles.guideGlossaryDef}>A way of organizing data. This tool supports 4: Relational (tables), Graph (nodes/edges), Document (JSON), and Time-Series.</span>
            </div>
            <div className={styles.guideGlossaryItem}>
              <span className={styles.guideGlossaryTerm}>Constraint</span>
              <span className={styles.guideGlossaryDef}>A rule that data must follow — like &quot;this field can&apos;t be empty&quot; (NN) or &quot;all values must be unique&quot; (UQ).</span>
            </div>
          </div>
        </div>
      </div>

      <div style={{textAlign:'center', padding:'24px 0', color:'#64748b', fontSize:12}}>
        Still have questions? Press <code>?</code> for keyboard shortcuts, or explore the Info and Commands tabs for more details.
      </div>
      {/* ════════════════════════════════════════════════════ */}
      {/*  13. More tools                                       */}
      {/* ════════════════════════════════════════════════════ */}

      <div className={styles.guideSection} id="gs-more">
        <div className={styles.guideSectionTitle}><Compass size={18} color="#3b82f6" /> 13. More Tools</div>
        <div className={styles.guideSectionSub}>Where the rest is. Tools &rarr; Feature map lists everything and can be searched</div>

        <div className={styles.guideWrapper}>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Database size={16} color="#93c5fd" /></span>
              Finding and keeping things
            </h3>
            <table className={styles.guideTable}>
              <thead><tr><th>Tool</th><th>Where</th><th>What it does</th></tr></thead>
              <tbody>
                <tr><td><strong>Bookmarks</strong></td><td>Right-click a table in the object tree &rarr; Bookmark</td><td>Pins it above the tree, for that connection</td></tr>
                <tr><td><strong>Search in tables</strong></td><td>Databases &rarr; More &rarr; Search in tables</td><td>Looks for a value in the data of every table</td></tr>
                <tr><td><strong>Snippets</strong></td><td>SQL Editor &rarr; Insert a snippet</td><td>Inserts saved pieces of SQL</td></tr>
                <tr><td><strong>Scripts and git</strong></td><td>SQL Editor &rarr; Scripts, History, Commit, Git log</td><td>Saved scripts, their earlier versions, and commits to a git folder on the server machine</td></tr>
                <tr><td><strong>All schemas</strong></td><td>The diagram&apos;s schema picker &rarr; All schemas</td><td>Every schema on one diagram, each in its own box</td></tr>
                <tr><td><strong>Sync</strong></td><td>Databases (Manage, once connected) &rarr; Sync…</td><td>Moves snippets, bookmarks and connections through a Google Drive, Dropbox or OneDrive folder</td></tr>
                <tr><td><strong>Cloud discovery</strong></td><td>Databases (Manage, once connected) &rarr; Cloud…</td><td>Lists managed databases in AWS, Google Cloud or Azure and turns one into a connection. It changes nothing in the cloud. The provider&apos;s library has to be installed first; the window names it</td></tr>
              </tbody>
            </table>
          </div>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Database size={16} color="#93c5fd" /></span>
              Changing and inspecting
            </h3>
            <table className={styles.guideTable}>
              <thead><tr><th>Tool</th><th>Where</th><th>What it does</th></tr></thead>
              <tbody>
                <tr><td><strong>Compare schemas</strong></td><td>Tools &rarr; Compare schemas</td><td>Lists the differences, writes the script to close them and can show them on the diagram</td></tr>
                <tr><td><strong>Defaults and primary keys</strong></td><td>Table Editor &rarr; a table &rarr; Schema</td><td>Edit <em>Default</em> or tick <em>PK</em>, read the SQL shown, then press <em>Apply to database</em></td></tr>
                <tr><td><strong>Views, routines and sequences</strong></td><td>Databases &rarr; More &rarr; Views, routines &amp; sequences</td><td>Edits views and routines, restarts a sequence or changes its step. Before a drop it lists the tables that point at the object</td></tr>
                <tr><td><strong>Step through a function</strong></td><td>Right-click a function &rarr; Step through…</td><td>PostgreSQL with the pldbgapi extension: line by line, with variables, call stack and breakpoints. Changes are rolled back unless you keep them</td></tr>
                <tr><td><strong>MongoDB tools</strong></td><td>Databases &rarr; More &rarr; MongoDB tools</td><td>Aggregation, validators and nested edits</td></tr>
                <tr><td><strong>Redis keys and slow log</strong></td><td>Databases &rarr; More &rarr; Redis keys &amp; slow log</td><td>Edits keys and reads the slow log. <em>Watch channels</em> shows published messages and live commands; with sign-in on, only administrators see it</td></tr>
                <tr><td><strong>Command-line console</strong></td><td>Databases &rarr; More &rarr; Command-line console</td><td>psql, mysql or sqlcmd, already installed on your own computer. Needs write mode, and the console allowed for that connection. Not offered in network mode</td></tr>
              </tbody>
            </table>
          </div>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Database size={16} color="#93c5fd" /></span>
              Looking after a server
            </h3>
            <table className={styles.guideTable}>
              <thead><tr><th>Tool</th><th>Where</th><th>What it does</th></tr></thead>
              <tbody>
                <tr><td><strong>Server info</strong></td><td>Databases &rarr; More &rarr; Server info</td><td>What the server says about itself</td></tr>
                <tr><td><strong>Session monitor, Blocking</strong></td><td>Databases &rarr; More &rarr; Session monitor, or Blocking &amp; performance</td><td>Who is connected and who is waiting for whom</td></tr>
                <tr><td><strong>Users and privileges</strong></td><td>Databases &rarr; More &rarr; User administration, or Database users &amp; privileges</td><td>The database&apos;s own accounts and grants</td></tr>
                <tr><td><strong>Backup and restore</strong></td><td>Databases &rarr; More &rarr; Backup (SQL dump), or Stored dumps and restore</td><td>Writes a dump and loads one back</td></tr>
                <tr><td><strong>Plug-ins</strong></td><td>Tools &rarr; Plug-ins</td><td>Database engines and panels from one folder on the server machine. On a shared server they stay off until it is started with <code>PLUGINS=1</code></td></tr>
              </tbody>
            </table>
            <p className={styles.guideText}>
              For PostgreSQL, MySQL and MariaDB, <strong>Stored dumps and restore</strong> also has a button that downloads a <code>pg_dump</code> or <code>mysqldump</code> backup. The program must be installed on the computer the server runs on (or set <code>PG_DUMP_PATH</code> or <code>MYSQLDUMP_PATH</code>); restore the file with <code>psql</code> or <code>mysql</code>.
            </p>
            <p className={styles.guideText}>
              On PostgreSQL, MySQL, MariaDB and SQLite, a SQL dump backup shows the database as it was at one moment. On other engines, rows in a table without a primary key that change during the backup may be missing or doubled, and the backup says so.
            </p>
            <p className={styles.guideText}>
              For Redis, the session monitor lists the connected clients with each one&apos;s last command name and the time since it, and can end a client&apos;s connection when changes are allowed. Its dashboard shows commands per second, key hit ratio and memory used; Redis has no locks, so there is no blocking chain. For Oracle, seeing other sessions needs the <code>SELECT_CATALOG_ROLE</code> role, and ending one needs the <code>ALTER SYSTEM</code> privilege.
            </p>
          </div>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Database size={16} color="#93c5fd" /></span>
              Signing in
            </h3>
            <p className={styles.guideText}>
              With <code>REQUIRE_AUTH=1</code> the server asks people to sign in. The first account is the owner; viewers can read and cannot change anything.
            </p>
            <p className={styles.guideText}>
              <strong>Directory sign-in (LDAP or Active Directory):</strong> also set <code>LDAP_URL</code> and <code>LDAP_BASE_DN</code>, then tick <strong>Use directory account</strong>. <code>LDAP_ADMIN_GROUP</code> and <code>LDAP_WRITER_GROUP</code> name the groups that decide roles.
            </p>
            <p className={styles.guideText}>
              <strong>Single sign-on (OpenID Connect):</strong> set <code>OIDC_ISSUER</code>, <code>OIDC_CLIENT_ID</code>, <code>OIDC_CLIENT_SECRET</code> and <code>OIDC_REDIRECT_URI</code> (ending in <code>/api/auth/oidc/callback</code>), then press <strong>Sign in with single sign-on</strong>.
            </p>
          </div>
          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Database size={16} color="#93c5fd" /></span>
              Using it from another PC
            </h3>
            <p className={styles.guideText}>
              Run <code>npm run lan</code>, or choose option 9 in <code>start.bat</code>. It serves the app on this PC&apos;s network address, port 5175, with sign-in required. Create the owner account first, in a browser on this PC. Databases stay read-only.
            </p>
            <p className={styles.guideText}>
              The connection is plain http unless you ask for HTTPS: run <code>npm run lan -- --https</code>, or answer y when <code>start.bat</code> option 9 asks. The app then makes its own certificate and keeps it, with its private key, in the <code>data/tls</code> folder.
            </p>
            <p className={styles.guideText}>
              No browser knows that certificate, so every computer that opens the app, this one included, first shows a warning such as &quot;Your connection is not private&quot;. Compare the SHA-256 fingerprint the browser shows for the certificate with the one printed where the app was started, then choose Advanced and continue. Type <code>https://</code> at the start of the address. The browser treats it as a different address from the http one, so you sign in again and what the browser itself remembered does not carry over. When this PC&apos;s network address changes, or after about two years, a new certificate is made and the warning comes back.
            </p>
            <p className={styles.guideText}>
              With a certificate the computers already trust, set <code>TLS_CERT</code> and <code>TLS_KEY</code> to its files instead; then there is no warning.
            </p>
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════ */}
      {/*  9. PLC / InfluxDB model — the industrial side, kept apart  */}
      {/* ══════════════════════════════════════════════════════════ */}
      <div className={styles.guideSection} id="gs-plc">
        <div className={styles.guideSectionTitle}><Cpu size={18} color="#22d3ee" /> 14. The PLC / InfluxDB Model</div>
        <p className={styles.guideText}>
          Everything above applies to any database. This section covers the <strong>PLC register model</strong> —
          the workbench&apos;s industrial-automation side, used for mapping a Programmable Logic Controller&apos;s
          memory to InfluxDB time-series data. Switch to it with the <strong>PLC model (InfluxDB)</strong> pill in
          the Table Editor and Query Builder. If you only work with SQL databases, you can skip this section
          entirely — nothing else in the tool depends on it.
        </p>

        <div className={styles.guideBlock}>
          <h3 className={styles.guideHeader}>
            <span className={styles.guideHeaderIcon} style={{background:'#164e63'}}><Layers size={16} color="#67e8f9" /></span>
            How it maps to a normal database
          </h3>
          <table className={styles.guideTable}>
            <thead><tr><th>PLC model</th><th>Equivalent</th><th>Notes</th></tr></thead>
            <tbody>
              <tr><td><strong>Measurement</strong></td><td>Table / collection</td><td>A named group of related fields</td></tr>
              <tr><td><strong>Field</strong></td><td>Column</td><td>One value, e.g. <code>PLC_PC_HeartBeat</code></td></tr>
              <tr><td><strong>Register (REG)</strong></td><td>&mdash;</td><td>The PLC memory address the value is read from, e.g. <code>D3100</code>. No SQL equivalent</td></tr>
              <tr><td><strong>TAG</strong></td><td>Index</td><td>Marks a field as indexed for fast filtering in InfluxDB</td></tr>
              <tr><td><strong>Width (1W / 2W)</strong></td><td>&mdash;</td><td>How many 16-bit registers the value occupies</td></tr>
            </tbody>
          </table>
        </div>

          <div className={styles.guideBlock}>
            <h3 className={styles.guideHeader}>
              <span className={styles.guideHeaderIcon} style={{background:'#78350f'}}><Hash size={16} color="#fdba74" /></span>
              Understanding Data Types (PLC DTYPE)
            </h3>
            <p className={styles.guideText}>
              Think of data types as different <strong>containers</strong> for your data. Just like you wouldn&apos;t store milk in a shoebox, each type of data needs the right container:
            </p>
            <table className={styles.guideTable}>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>What It Stores</th>
                  <th>Example</th>
                  <th>Width</th>
                </tr>
              </thead>
              <tbody>
                <tr><td><code>u16</code></td><td>Positive whole numbers (0 to 65,535)</td><td><code>heartbeat_counter</code></td><td>1W</td></tr>
                <tr><td><code>i16</code></td><td>Signed whole numbers (-32,768 to 32,767)</td><td><code>temperature_delta</code></td><td>1W</td></tr>
                <tr><td><code>u32</code></td><td>Large positive numbers (0 to 4 billion)</td><td><code>total_cycle_count</code></td><td>2W</td></tr>
                <tr><td><code>i32</code></td><td>Large signed numbers</td><td><code>machine_uptime_seconds</code></td><td>2W</td></tr>
                <tr><td><code>f32</code></td><td>Decimal numbers with fractions</td><td><code>pressure_kpa</code></td><td>2W</td></tr>
                <tr><td><code>bit0-bit15</code></td><td>Binary on/off switches (16 per register)</td><td><code>door_switch_1</code></td><td>1W</td></tr>
                <tr><td><code>lobyte/hibyte</code></td><td>Two values packed into one register</td><td><code>error_major/error_minor</code></td><td>1W</td></tr>
              </tbody>
            </table>
          </div>

        <div className={styles.guideBlock}>
          <h3 className={styles.guideHeader}>
            <span className={styles.guideHeaderIcon} style={{background:'#7f1d1d'}}><ShieldAlert size={16} color="#fca5a5" /></span>
            Register overlaps
          </h3>
          <p className={styles.guideText}>
            Two fields claiming the same memory register is the one error unique to this model. Overlapping rows are
            highlighted in <strong style={{color:'#fca5a5'}}>red</strong> in the editor — check the <strong>REG</strong>
            column and move one of them.
          </p>
          <div className={styles.guideTip}>
            <span className={`${styles.guideBadge} ${styles.guideBadgeGreen}`}>Normal</span> Bit fields
            (<code>bit0</code>&ndash;<code>bit15</code>) are <em>meant</em> to share one register — sixteen on/off
            switches packed into sixteen bits. Only non-bit overlaps are a problem.
          </div>
        </div>

        <div className={styles.guideBlock}>
          <h3 className={styles.guideHeader}>
            <span className={styles.guideHeaderIcon} style={{background:'#1e3a5f'}}><Activity size={16} color="#60a5fa" /></span>
            Line Protocol &amp; InfluxDB
          </h3>
          <p className={styles.guideText}>
            InfluxDB is a database built for time-stamped data — sensor readings arriving every second. It ingests
            <strong> Line Protocol</strong>, which looks like:
          </p>
          <pre className={styles.guideCode}>measurement,tag=value field=0.0 timestamp</pre>
          <p className={styles.guideText}>
            Export it from the PLC lane&apos;s <strong>Commands</strong> tab (&quot;Line Protocol&quot;), which also
            offers the same model as PostgreSQL DDL, JSON, CSV and an HTML data dictionary.
          </p>
        </div>
      </div>

    </div>
  );
}
