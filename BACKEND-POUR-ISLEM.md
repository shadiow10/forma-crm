# Pour Islem : ce qui a changé dans ma branche et le backend à faire

Branche `redesign-yanis`, comparée à `main`, mise à jour le 24 décembre 2026.

**En bref**
- Je n'ai touché **qu'au frontend** : aucune migration, aucune fonction, aucun workflow. La dernière migration reste `0055_date_limits.sql`.
- Les écrans des tâches 7, 8, 9, 12, 13 et 16 sont prêts. Ils marchent avec la base actuelle, et les parties qui ont besoin de toi **s'activent toutes seules** quand tes colonnes et tes fonctions existent.
- Pour ça, il faut **exactement les noms de la partie 2**. Si tu préfères d'autres noms, dis-le-moi avant.
- **Nouveau le 24 décembre :** l'espace équipe Classtra (`/equipe`). L'écran est prêt, et la **partie 6** dit ce qu'il faut côté base. La page reste fermée d'ici là.
- Tout ce qui est décrit ici est sur GitHub, dans `redesign-yanis`.

---

## 1. Ce qui a changé dans ma branche depuis `main`

### 1.1 Animation de chargement (commit `95050d9`)
- Le squelette suit la vraie mise en page de chaque écran. La page se révèle de haut en bas derrière la ligne lumineuse.
- Fichiers : `Skeleton.tsx`, `index.css`.

### 1.2 Corrections de l'audit (commit `3af7bf6`)
- **Présences :** plus aucune absence automatique. Il faut cliquer sur « Marquer les autres absents ».
- **Reçu :** un clic sur un paiement ouvre le reçu dans un panneau (`PaymentPanel`).
- **Inscription avec paiements :** la corbeille devient « Marquer comme abandonné ».
- **Certificat et export du catalogue :** plus de « 0 mois » pour une formation mensuelle.
- **Petites corrections :** recherche sans accents (`lib/search.ts`), image abîmée, heures des salles, « NaN » du paiement multiple, `/reclamations`, réponses arrivées en retard, fenêtre bloquée sur « Enregistrement… », messages d'erreur en orange.

### 1.3 Nouveau : le reste des tâches frontend

| Sujet | Ce qui change |
|---|---|
| Tâche 14, HI-04 | Un groupe annulé paie encore l'enseignant pour les mois où il a eu des séances |
| Tâche 15, HI-05 | Les heures sont comptées à la minute, seul le montant final est arrondi. 3 séances de 1 h 30 = 4,5 h |
| Tâche 7, LO-14 | Paiement limité à ce qui est dû. Pour payer plus, on choisit un nombre de mois à l'avance |
| Tâche 8 | « Séances : 3/4 · payé jusqu'au mois 1 · 1 restante » sur l'élève, l'inscription, les paiements et le reçu |
| Tâche 9, LO-05 | Une formation déjà suivie n'est plus proposée, ni dans l'inscription, ni dans l'ajout à un groupe |
| Tâche 12 | Bouton, fenêtre, lignes et reçu de remboursement (cachés tant que la base ne les a pas) |
| Tâche 13 | Avant de changer un prix ou un nombre de séances, l'effet sur les dettes est affiché. Avant un retrait de groupe, la dette qui disparaîtrait est annoncée |
| Tâche 16 | « Marquer les autres absents » ignore les élèves arrivés après la date |
| ME-01 | Rouvrir une inscription vide sa date de fin `ends_on` |
| ME-04 | Import : une date de naissance impossible est laissée vide et sa ligne est indiquée |
| ME-05, ME-06 | Une lecture qui échoue ne montre plus une liste vide. « Enregistré, mais l'affichage n'a pas pu être actualisé », avec « Réessayer » |
| ME-08 | Les paramètres comptent aussi les élèves archivés, comme la base |
| ME-11 | Les fenêtres gardent le focus du clavier et le rendent à la fermeture. Les cartes s'ouvrent avec Entrée |
| LO-04, LO-10 | Réclamations au-delà de 1 000 lignes ; cache vidé à chaque fin de session |

Fichiers à regarder : `lib/finance.ts`, `lib/queries.ts` (`Features`), `data.tsx`, `pages/forms.tsx`, `pages/Payments.tsx`, `pages/Sessions.tsx` (nouveau), `appUI.tsx` (`useDialog`).

### 1.4 Cinq écrans pour du backend qui existait déjà (rien à faire pour toi)

| Écran | Ce qu'il utilise |
|---|---|
| Présences : « Effacer » une marque (directeur, secrétaire) | `delete` sur `attendance` |
| Fiche élève : téléphone d'urgence, nom du parent, responsable du suivi | `parent_phone`, `parent_name`, `staff` |
| Documents d'un enseignant : changer le nom ou le type | `update (kind, name)` sur `teacher_documents` |
| Documents d'un élève : ajouter, voir, valider, supprimer | `student_documents` |
| Paiement : « Déplacer » vers une autre inscription du même élève (directeur) | `payments.enrollment_id`, avec l'ancienne formation écrite dans `change_reason` |

### 1.5 Espace équipe Classtra
- Nouvelle page `/equipe` : `pages/Team.tsx`, `pages/teamCopy.ts` et la route dans `main.tsx`. Voir la partie 6.

> Les montants de paie affichés changent aussi pour les **mois passés** (tâches 14 et 15).

---

## 2. Le contrat : les noms que le frontend attend

### Comment le frontend détecte ta migration

| Le frontend lit | Si ça existe |
|---|---|
| `payments`: `months_ahead, month_to, refund_of, refund_reason` (les 4 ensemble) | `features.payments` : bouton Rembourser, `months_ahead` envoyé |
| `enrollment_balances`: `months_paid, sessions_used, sessions_paid` (les 3 ensemble) | `features.months` : date d'effet des prix, plus d'avertissement au retrait d'un groupe |

**Important :** mets les colonnes et les fonctions d'un même groupe dans **la même migration**. Dès que les colonnes existent, l'écran appelle les fonctions.

### Colonnes

| Table ou vue | Colonne | Règle |
|---|---|---|
| `payments` | `months_ahead int not null default 0` | Mois payés à l'avance choisis. Le bureau doit pouvoir l'insérer et le modifier (`grant`) |
| `payments` | `month_to int` | Dernier mois réglé, `month_no` étant le premier. Rempli par la base |
| `payments` | `refund_of bigint` | Paiement d'origine d'un remboursement |
| `payments` | `refund_reason text` | Raison du remboursement |
| `payments` | `status = 'refund'` | Nouvelle valeur, avec un `amount` **négatif** |
| `enrollment_balances` | `months_paid, sessions_used, sessions_paid` | À ajouter **à la fin** de la vue |

### Fonctions (RPC)

```
refund_payment(p_payment_id, p_amount, p_reason, p_method)
group_members_on(p_group_id, p_day)            -> lignes avec student_id
change_enrollment_fee(p_enrollment_id, p_fee, p_discount_id, p_from, p_dry)
                                               -> jsonb { old_owed, new_owed }
change_course_terms(p_course_id, p_price, p_sessions, p_from, p_dry)
                                               -> jsonb { students, old_owed, new_owed }
```

- `p_amount` est **positif** ; c'est la fonction qui écrit la ligne négative.
- `p_dry = true` : calcule et renvoie l'effet **sans rien écrire**. L'écran l'appelle d'abord, demande la confirmation, puis rappelle avec `false`.
- `change_enrollment_fee` : `old_owed` et `new_owed` sont le **total dû** de l'inscription, avant de retirer ce qui est payé.
- `change_course_terms` : `old_owed` et `new_owed` sont la somme des **restes à payer** des élèves touchés, et `students` leur nombre.

### Codes d'erreur
`CL001` à `CL017` sont pris. Le frontend traduit déjà ceux-ci en français, anglais et arabe :

| Code | Sens |
|---|---|
| `CL010` (existe) | Montant au-dessus de ce qui est dû |
| `CL017` (existe) | Raison absente ou trop courte |
| `CL018` | Remboursement plus grand que ce qui reste du paiement |
| `CL019` | Paiement supprimé ou baissé alors qu'il a un remboursement |
| `CL020` | Élève déjà inscrit à cette formation |

---

## 3. Le backend à faire, par priorité

### Priorité 1 : l'argent

**A. Enregistrer les mois dus (tâche 13, HI-01, HI-02, HI-03, ME-01)**
- **Problème :** `private.months_due` recalcule tout à chaque affichage. Une réinscription refacture les anciens mois, un changement de groupe efface la dette, un nouveau prix change le passé.
- **À faire :** garder une ligne par mois commencé (inscription, numéro du mois, montant, nombre de séances, date de début), par exemple `enrollment_months`.
- Règles attendues :
  - compter à partir de la date la plus tardive entre `enrolled_on` et la première présence dans le groupe ;
  - un retrait ou un changement de groupe garde les mois déjà dus ;
  - un nouveau prix ou nombre de séances ne touche que les mois commencés à partir de `p_from` ;
  - rouvrir une inscription (`Inscrit`, `En cours`) vide `ends_on`.
- Une absence excusée (`E`) ne compte pas comme séance utilisée, comme aujourd'hui (`0031`).
- **Reprise des données :** remplir les mois déjà dus sans changer les soldes actuels. Compare les soldes avant et après, école par école.

**B. Limiter chaque paiement (tâche 7, ME-02, LO-14)**
- **Problème :** `0053` ne vérifie que les modifications. Deux postes peuvent encaisser deux fois la même somme.
- **À faire :** la même limite à la création et à la modification, avec un verrou sur l'inscription (`select … for update`), et `CL010` au-delà.
- Formule de l'écran, `paymentCap` dans `lib/finance.ts` :
  - reste dû = `max(0, dû - payé)` ;
  - avec des mois à l'avance : reste dû `+ months_ahead × prix du mois`, moins la partie déjà payée d'un mois commencé ;
  - mois à l'avance seulement pour une inscription mensuelle `Inscrit` ou `En cours`.
- Attention : aujourd'hui une modification accepte un seul mois à l'avance. L'écran s'y limite tant que `months_ahead` n'existe pas.
- À vérifier aussi : `create_enrollment` insère le premier paiement.

**C. Remboursements (tâche 12)**
- `refund_payment` : directeur seulement, raison de 5 caractères au moins, montant au plus égal à ce qui reste du paiement.
- Le paiement d'origine ne change pas. Le remboursement est une ligne à part, datée du jour à Alger.
- La somme `status <> 'deleted'` de `enrollment_balances` fonctionne telle quelle avec un montant négatif. Vérifie les contraintes et les déclencheurs qui exigent un montant positif.
- Refuser de supprimer un paiement remboursé, ou de le baisser sous le montant remboursé (`CL019`). Un remboursement se supprime comme un paiement, avec une raison.

### Priorité 2 : les données justes

**D. Inscriptions en double (tâche 9, LO-05)**
- Une seule inscription active (`Inscrit`, `En cours`) par élève et par formation : `CL020` à la création et à la réouverture.
- Avant : **lister les doublons existants** et les faire régler par les écoles. Ne rien supprimer automatiquement.

**E. Qui était dans le groupe ce jour-là (tâche 16, HI-06)**
- Garder les dates d'entrée et de sortie des groupes, puis `group_members_on`.
- L'enseignant du groupe doit pouvoir l'appeler. Il ne lit pas les inscriptions, donc sans cette fonction son bouton compte encore tout le groupe.

**F. Séances utilisées et payées (tâche 8)**
- `sessions_used` : séances du groupe depuis la première présence (`P` ou `L`), jusqu'à `ends_on`, moins les excusées.
- `sessions_paid` : séances des mois entièrement payés. `months_paid` : nombre de ces mois.
- En attendant, l'écran fait ce calcul lui-même (`usedSessions`), en lisant `attendance`.

### Priorité 3 : la sauvegarde

**G. Documents des enseignants (tâche 17, HI-07)**
- `.github/workflows/backup.yml` (vers les lignes 83 à 97) ne copie que `student-documents`. Ajoute `teacher-documents`, avec le même contrôle du nombre de fichiers.
- Fais ensuite un essai de restauration.

### Priorité 4 : sécurité et petits points

| Réf. | À faire |
|---|---|
| ME-07 | `ends_on` modifiable seulement par le directeur et les déclencheurs ; type de facturation égal à celui de la formation. **À mettre avec A** : tant que `features.months` est faux, l'écran envoie `ends_on: null` quand la secrétaire rouvre une inscription |
| ME-08 | Règle à choisir ensemble : les archivés comptent-ils dans la limite ? L'écran suit la base d'aujourd'hui (oui). Si tu changes, préviens-moi |
| LO-06 | Ajouter `revenue_share` aux valeurs gardées par le journal (`0054`, ligne 90) |
| LO-07 | Garder l'ancienne inscription et l'ancien mois dans l'historique d'un paiement |
| LO-08 | Fixer `author_id` d'une note par un déclencheur |
| LO-09 | Ajouter un membre seulement par invitation |
| LO-15 | Refuser un paiement daté après `private.today()` |
| LO-16 | HMAC avec clé secrète pour l'adresse IP, effacée après 24 h |
| LO-17 | `renewals.sql` : 3 jours de grâce pour un essai, et la date d'Alger |
| LO-18 | Lancer les six `client/src/lib/*.check.mjs` dans `ci.yml` ; ajouter un README |
| RI-01 | Vérifier les réglages de connexion en ligne (mot de passe, adresses) |
| RI-02, RI-08 | Purge des écoles : droits de `service_role`, et revérifier l'annulation juste avant de supprimer |
| RI-05 | Verrou sur les limites d'élèves et d'invitations |
| RI-06 | Protection contre les commandes anonymes en masse |
| RI-10 | Vérifier si le dépôt est public, et retirer les documents internes |
| Divers | `supabase/tests/verify_live.sql` cherche encore le déclencheur `guard_enrollment_total`, supprimé par `0049` : la vérification échoue à tort |
| Divers | Corriger à la main l'élève né le 04/11/5555 |

---

## 4. Ordre conseillé
1. Lister les doublons et sauvegarder la base.
2. Migration des paiements : B et C (active `features.payments`).
3. Migration des mois dus : A, E, F et ME-07 (active `features.months`).
4. Migration des doublons : D, une fois les anciens réglés.
5. G, puis la priorité 4.
6. L'espace équipe (partie 6) est indépendant : il peut se faire avant ou après.

Avant d'appliquer en ligne : `npx supabase migration list` pour vérifier que `0055` y est, puis les tests `supabase/tests/rls.test.mjs` et `old_rows.test.mjs`.

Cas à ajouter aux tests :
- réinscription dans le même groupe ;
- changement de groupe avec une dette ;
- nouveau prix au milieu d'un mois ;
- deux paiements en même temps ;
- remboursement partiel, puis total ;
- secrétaire qui tente un remboursement.

## 5. Ce qui est testé et ce qui ne l'est pas
- **Testé :** types, calculs (`finance.check.mjs`, `sheet.check.mjs`), build, et les écrans avec des données d'essai, avec et sans les nouvelles colonnes **simulées**.
- **Pas testé :** la vraie base, un compte secrétaire ou enseignant, et tes vraies fonctions. Il faudra essayer ensemble après ta migration.

---

## 6. Espace équipe Classtra (`/equipe`)

**But :** ne plus gérer les commandes, les packs, les demandes et les abonnements à la main dans Supabase.

La page appelle d'abord `is_classtra_team()`. Si la fonction n'existe pas ou renvoie `false`, elle affiche « Page réservée à l'équipe Classtra » et ne demande rien d'autre. Cacher la page ne protège rien : **c'est chaque fonction qui doit vérifier l'accès.**

### 6.1 Qui est dans l'équipe
- Une table dans le schéma `private`, par exemple `private.classtra_team (user_id uuid primary key references auth.users on delete cascade, added_at timestamptz)`.
- Aucun droit pour `anon` ni `authenticated`. On ajoute quelqu'un seulement en SQL dans Supabase, jamais depuis l'application.
- Ne pas ajouter de rôle à `school_members` : ce rôle est lié à une seule école.
- Un membre de l'équipe n'a pas besoin d'avoir une école.

### 6.2 Les fonctions attendues (noms et paramètres exacts)

```
is_classtra_team()                                        -> boolean
team_overview()                                           -> jsonb (voir 6.3)
team_set_order_status(p_order_id, p_status)               -> void
team_set_order_notes(p_order_id, p_notes)                 -> void
team_set_pack_status(p_pack_id, p_status, p_students)     -> void
team_set_request_status(p_request_id, p_status)           -> void
team_cancel_deletion(p_school_id)                         -> void
team_extend_school(p_school_id, p_billing)                -> date (nouveau paid_until)
```

Mets-les toutes dans **la même migration** : dès que `is_classtra_team()` renvoie `true`, la page appelle les autres.

Pour toutes :
- `security definer set search_path = ''`, puis `revoke execute … from public, anon` et `grant execute … to authenticated` ;
- première ligne : si l'appelant n'est pas dans l'équipe, erreur `42501`. Seule exception, `is_classtra_team()`, qui renvoie `false` ;
- `select … for update` sur la ligne avant de changer un statut, pour que deux clics ne comptent pas deux fois ;
- garder une trace : qui, quelle action, sur quoi, quand.

### 6.3 Ce que renvoie `team_overview()`

Un seul objet, avec quatre listes. Une liste vide doit être `[]`, pas `null`. Les plus récentes d'abord ; pour les écoles, la fin d'abonnement la plus proche d'abord. Sans les écoles de démonstration.

| Liste | Champs |
|---|---|
| `orders` | `id, created_at, school_name, school_type, wilaya, director_name, email, phone, billing, extra_students, extra_on_quote, status, notes, school_id, renews_school_id` |
| `packs` | `id, created_at, school_id, pack, on_quote, status` |
| `requests` | `id, created_at, school_id, kind, status, note` |
| `schools` | `id, name, billing, paid_until, delete_after, student_limit, students, director_name, email, phone` |

- `students` : nombre d'élèves compté comme dans `enforce_student_limit`.
- `director_name`, `email`, `phone` : comme dans `renewals.sql` (premier directeur, téléphone de la dernière commande).
- Ne pas renvoyer `ip_hash` ni `user_id`, ni aucune donnée d'élève.

### 6.4 Règles de chaque action

| Fonction | Règle |
|---|---|
| `team_set_order_status` | De `nouveau` ou `contacté` vers `contacté`, `payé` ou `annulé`. Une commande déjà `payé` ou `annulé` ne change plus. `payé` doit déclencher l'ouverture ou le renouvellement comme aujourd'hui (`0026`, `order-approved`) : changer le statut suffit, ne pas refaire l'ouverture |
| `team_set_order_notes` | Remplace `notes` ; `null` efface |
| `team_set_pack_status` | De `nouveau` vers `payé` ou `annulé`. Pack de 500 ou 1 000 : `p_students` est `null`, et `grow_student_limit` augmente déjà la limite. Pack sur devis (`pack` est `null`) : `p_students` est obligatoire et s'ajoute à `student_limit` dans la même transaction |
| `team_set_request_status` | De `nouveau` vers `fait` ou `annulé`. Le déclencheur `handle_school_request` programme déjà la suppression |
| `team_cancel_deletion` | Vide `delete_after` et `delete_requested_by`. À faire avec RI-08 : refuser si la purge a commencé |
| `team_extend_school` | `p_billing` vaut `monthly`, `semester` ou `yearly`. Même calcul que `approve_order` : à partir de `paid_until`, ou d'aujourd'hui (`private.today()`) si c'est passé. Mettre aussi `billing`, sinon une école en essai garde seulement 3 jours de grâce |

**À vérifier :** `grow_student_limit` fait `coalesce(student_limit, 500) + pack`. Une école **sans limite** (`null`) se retrouverait donc limitée après l'achat d'un pack.

### 6.5 Tests à ajouter
- un directeur, une secrétaire, un enseignant et un visiteur : `is_classtra_team()` ne renvoie jamais `true`, et toutes les autres fonctions sont refusées ;
- aucun compte ne peut s'ajouter à l'équipe ni lire la liste de ses membres ;
- commande marquée `payé` deux fois : une seule école ouverte, un seul mois ajouté ;
- pack sur devis sans `p_students` : refusé ;
- fermeture, puis annulation : l'école peut de nouveau écrire.

### 6.6 État
- **Testé :** la page avec ces fonctions **simulées**, sur ordinateur et sur téléphone en arabe, et le refus quand les fonctions n'existent pas.
- **Pas testé :** la vraie base, l'ouverture réelle d'une école et l'email envoyé.
- **Conseillé :** mot de passe fort et double authentification pour les comptes de l'équipe, car ils voient les coordonnées de toutes les écoles.
