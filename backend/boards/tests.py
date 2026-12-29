from unittest.mock import patch

from rest_framework.test import APITestCase
from rest_framework import status
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework_simplejwt.tokens import RefreshToken
from users.models import User
from .models import Board, Post, Category, Comment, Notification, Draft


class PostAPITestCase(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username='testuser', email='test@example.com', password='password123',
            is_verified=True, is_active=True,
        )
        self.category = Category.objects.create(name='Test Category')
        self.board = Board.objects.create(name='Test Board', category=self.category)
        # JWT 인증
        token = RefreshToken.for_user(self.user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def test_post_create_and_list(self):
        url = reverse('post-list-create', kwargs={'board_id': self.board.id})
        data = {
            'title': 'Test Post',
            'content_md': '## test content for creation',
            'board_id': self.board.id,
        }
        response = self.client.post(url, data, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Post.objects.count(), 1)
        self.assertEqual(Post.objects.get().title, 'Test Post')

        # Test Post List
        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), 1)

    def test_post_detail_view(self):
        post = Post.objects.create(
            author=self.user, board=self.board,
            title='Detail Test Post', content_md='detail test content',
        )
        url = reverse('post-detail-update-destroy', kwargs={'post_id': post.id})

        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['title'], 'Detail Test Post')

    def test_post_detail_increments_views_with_atomic_update(self):
        post = Post.objects.create(
            author=self.user, board=self.board,
            title='Viewed Post', content_md='detail test content', views=7,
        )
        url = reverse('post-detail-update-destroy', kwargs={'post_id': post.id})

        with CaptureQueriesContext(connection) as queries:
            response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['views'], 8)

        post.refresh_from_db()
        self.assertEqual(post.views, 8)

        post_selects = [
            query['sql']
            for query in queries.captured_queries
            if query['sql'].startswith('SELECT')
            and 'FROM "post"' in query['sql']
            and 'WHERE "post"."id"' in query['sql']
        ]
        self.assertEqual(len(post_selects), 1)

        atomic_view_updates = [
            query['sql']
            for query in queries.captured_queries
            if query['sql'].startswith('UPDATE "post"')
            and '"views" = ("post"."views" + 1)' in query['sql']
        ]
        self.assertEqual(len(atomic_view_updates), 1)

    def test_post_update_board(self):
        second_board = Board.objects.create(name='Second Board', category=self.category)
        post = Post.objects.create(
            author=self.user, board=self.board,
            title='Post to Move', content_md='original content for move',
        )
        url = reverse('post-detail-update-destroy', kwargs={'post_id': post.id})

        response = self.client.patch(url, {'board_id': second_board.id}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        post.refresh_from_db()
        self.assertEqual(post.board.id, second_board.id)


@override_settings(USE_LOCAL_STORAGE=True, MEDIA_URL='/media/')
class PostListPerformanceTest(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username='u', email='u@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.other_user = User.objects.create_user(
            username='other', email='other@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.category = Category.objects.create(name='Cat')
        self.board = Board.objects.create(name='Board', category=self.category)

        token = RefreshToken.for_user(self.user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def test_default_list_omits_attachments_and_photo_view_keeps_url_name_without_head_object(self):
        file_key = f'uploads/2026/07/03/{self.user.id}/image.jpg'
        Post.objects.create(
            author=self.user,
            board=self.board,
            title='with attachment',
            content_md='x',
            attachment_paths=[{'path': file_key, 'name': 'image.jpg'}],
        )

        with patch('boards.serializers.get_s3_client') as get_s3_client:
            response = self.client.get(reverse('post-list-create', kwargs={'board_id': self.board.id}))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        get_s3_client.assert_not_called()
        self.assertNotIn('attachment_paths', response.data['results'][0])

        with patch('boards.serializers.get_s3_client') as get_s3_client:
            response = self.client.get(
                reverse('post-list-create', kwargs={'board_id': self.board.id}),
                {'view': 'photo'},
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        get_s3_client.assert_not_called()
        attachments = response.data['results'][0]['attachment_paths']
        self.assertEqual(attachments, [{'url': f'/media/{file_key}', 'name': 'image.jpg', 'gated': False}])
        self.assertNotIn('size', attachments[0])

    def test_list_counts_are_annotated_without_per_row_count_queries(self):
        post = Post.objects.create(
            author=self.user,
            board=self.board,
            title='counted',
            content_md='x',
        )
        post.likes.add(self.user, self.other_user)
        for idx in range(3):
            Comment.objects.create(post=post, author=self.other_user, content=f'comment {idx}')

        with CaptureQueriesContext(connection) as queries:
            response = self.client.get(
                reverse('post-list-create', kwargs={'board_id': self.board.id}),
                {'page_size': 10},
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        item = response.data['results'][0]
        self.assertEqual(item['likes_count'], 2)
        self.assertEqual(item['comment_count'], 3)

        per_row_count_queries = [
            query['sql']
            for query in queries.captured_queries
            if (
                'COUNT' in query['sql']
                and (
                    ('FROM "comment"' in query['sql'] and 'WHERE "comment"."post_id"' in query['sql'])
                    or ('FROM "post_like"' in query['sql'] and 'WHERE "post_like"."post_id"' in query['sql'])
                )
            )
        ]
        self.assertEqual(per_row_count_queries, [])

    def test_all_posts_list_keeps_private_boundaries(self):
        Post.objects.create(author=self.user, board=self.board, title='public', content_md='x')
        Post.objects.create(
            author=self.other_user,
            board=self.board,
            title='staff only',
            content_md='x',
            post_type=Post.PostType.STAFF_ONLY,
        )
        Post.objects.create(
            author=self.user,
            board=self.board,
            title='own justification',
            content_md='x',
            post_type=Post.PostType.JUSTIFICATION_LETTER,
        )
        Post.objects.create(
            author=self.other_user,
            board=self.board,
            title='other justification',
            content_md='x',
            post_type=Post.PostType.JUSTIFICATION_LETTER,
        )
        staff_board = Board.objects.create(name='Staff Board', category=self.category)
        Board.objects.filter(pk=staff_board.pk).update(read_permission='staff')
        Post.objects.create(author=self.other_user, board=staff_board, title='private board', content_md='x')

        response = self.client.get(reverse('all-posts-list'))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        titles = {item['title'] for item in response.data['results']}
        self.assertEqual(titles, {'public', 'own justification'})


class NotificationPerformanceTest(APITestCase):
    def setUp(self):
        self.recipient = User.objects.create_user(
            username='recipient', email='recipient@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.actor = User.objects.create_user(
            username='actor', email='actor@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.category = Category.objects.create(name='Cat')
        self.board = Board.objects.create(name='Board', category=self.category)

        token = RefreshToken.for_user(self.recipient)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def _create_notification(self, idx, is_read=False):
        post = Post.objects.create(
            author=self.recipient,
            board=self.board,
            title=f'post {idx}',
            content_md='x',
        )
        comment = Comment.objects.create(
            post=post,
            author=self.actor,
            content=f'comment {idx}',
        )
        return Notification.objects.create(
            recipient=self.recipient,
            actor=self.actor,
            notification_type=Notification.NotificationType.COMMENT,
            post=post,
            comment=comment,
            is_read=is_read,
        )

    def test_notification_list_selects_related_objects(self):
        for idx in range(50):
            self._create_notification(idx)

        with CaptureQueriesContext(connection) as queries:
            response = self.client.get(reverse('notification-list'), {'page_size': 50})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), 50)

        related_lookup_queries = [
            query['sql']
            for query in queries.captured_queries
            if (
                ('FROM "post"' in query['sql'] and 'WHERE "post"."id"' in query['sql'])
                or ('FROM "board"' in query['sql'] and 'WHERE "board"."id"' in query['sql'])
                or ('FROM "comment"' in query['sql'] and 'WHERE "comment"."id"' in query['sql'])
                or (
                    'FROM "user"' in query['sql']
                    and f'WHERE "user"."id" = {self.actor.id}' in query['sql']
                )
            )
        ]
        self.assertEqual(related_lookup_queries, [])

    def test_unread_count_and_mark_read_are_unchanged(self):
        first = self._create_notification(1)
        self._create_notification(2)
        self._create_notification(3, is_read=True)

        response = self.client.get(reverse('notification-unread-count'))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['unread_count'], 2)

        response = self.client.post(reverse('notification-mark-read', kwargs={'notification_id': first.id}))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['success'], True)

        response = self.client.get(reverse('notification-unread-count'))
        self.assertEqual(response.data['unread_count'], 1)

        response = self.client.post(reverse('notification-mark-all-read'))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['success'], True)

        response = self.client.get(reverse('notification-unread-count'))
        self.assertEqual(response.data['unread_count'], 0)


class PostVisibilityHardeningTest(APITestCase):
    """Tier A 보안 강화: STAFF_ONLY/JUSTIFICATION 접근·post_type 조작·attachment 소유권."""

    def setUp(self):
        self.category = Category.objects.create(name='Cat')
        self.board = Board.objects.create(name='Gen', category=self.category)
        self.staff = User.objects.create_user(
            username='staff', email='staff@example.com', password='pw',
            is_verified=True, is_active=True, is_staff=True,
        )
        self.user = User.objects.create_user(
            username='u', email='u@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.attacker = User.objects.create_user(
            username='a', email='a@example.com', password='pw',
            is_verified=True, is_active=True,
        )

    def _auth(self, user):
        token = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def test_staff_only_post_hidden_from_regular_user(self):
        staff_post = Post.objects.create(
            author=self.staff, board=self.board,
            title='staff secret', content_md='x',
            post_type=Post.PostType.STAFF_ONLY,
        )
        self._auth(self.user)
        res = self.client.get(reverse('post-detail-update-destroy', kwargs={'post_id': staff_post.id}))
        self.assertIn(res.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))

    def test_staff_only_post_visible_to_staff(self):
        staff_post = Post.objects.create(
            author=self.staff, board=self.board,
            title='staff secret', content_md='x',
            post_type=Post.PostType.STAFF_ONLY,
        )
        self._auth(self.staff)
        res = self.client.get(reverse('post-detail-update-destroy', kwargs={'post_id': staff_post.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def test_post_type_cannot_be_changed_by_author(self):
        post = Post.objects.create(
            author=self.user, board=self.board,
            title='mine', content_md='x',
            post_type=Post.PostType.DEFAULT,
        )
        self._auth(self.user)
        url = reverse('post-detail-update-destroy', kwargs={'post_id': post.id})
        self.client.patch(url, {'post_type': Post.PostType.STAFF_ONLY}, format='json')
        post.refresh_from_db()
        self.assertEqual(post.post_type, Post.PostType.DEFAULT)

    def test_attachment_must_be_owned_by_requester(self):
        self._auth(self.attacker)
        url = reverse('post-list-create', kwargs={'board_id': self.board.id})
        victim_path = f"uploads/2025/01/01/{self.user.id}/abc.png"
        res = self.client.post(url, {
            'title': 'x',
            'content_md': 'y',
            'board_id': self.board.id,
            'attachment_paths': [{'path': victim_path, 'name': 'abc.png'}],
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_own_attachment_is_accepted(self):
        self._auth(self.user)
        url = reverse('post-list-create', kwargs={'board_id': self.board.id})
        own_path = f"uploads/2025/01/01/{self.user.id}/abc.png"
        res = self.client.post(url, {
            'title': 'x',
            'content_md': 'y',
            'board_id': self.board.id,
            'attachment_paths': [{'path': own_path, 'name': 'abc.png'}],
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)

    def test_markdown_media_must_be_owned_by_requester(self):
        self._auth(self.attacker)
        url = reverse('post-list-create', kwargs={'board_id': self.board.id})
        victim_path = f"uploads/2025/01/01/{self.user.id}/victim.png"

        for content_md in (
            f'![victim](media-key://{victim_path})',
            f'![victim](https://cdn.example.com/{victim_path}?version=1)',
        ):
            with self.subTest(content_md=content_md):
                res = self.client.post(url, {
                    'title': 'x',
                    'content_md': content_md,
                    'board_id': self.board.id,
                }, format='json')
                self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    @patch('boards.views.posts.delete_files')
    def test_removed_foreign_markdown_media_is_not_deleted(self, delete_files):
        victim_path = f"uploads/2025/01/01/{self.user.id}/victim.png"
        poisoned_post = Post.objects.create(
            author=self.attacker,
            board=self.board,
            title='poisoned',
            content_md=f'![victim](media-key://{victim_path})',
        )
        self._auth(self.attacker)

        res = self.client.patch(
            reverse('post-detail-update-destroy', kwargs={'post_id': poisoned_post.id}),
            {'content_md': 'clean'},
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        delete_files.assert_not_called()

    @patch('boards.views.posts.delete_files')
    def test_unreferenced_own_markdown_media_is_deleted(self, delete_files):
        own_path = f"uploads/2025/01/01/{self.user.id}/own.png"
        post = Post.objects.create(
            author=self.user,
            board=self.board,
            title='own media',
            content_md=f'![own](media-key://{own_path})',
        )
        self._auth(self.user)

        res = self.client.patch(
            reverse('post-detail-update-destroy', kwargs={'post_id': post.id}),
            {'content_md': 'clean'},
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        delete_files.assert_called_once_with({own_path})

    @patch('boards.views.posts.delete_files')
    def test_referenced_own_markdown_media_is_not_deleted(self, delete_files):
        own_path = f"uploads/2025/01/01/{self.user.id}/shared.png"
        post = Post.objects.create(
            author=self.user,
            board=self.board,
            title='first reference',
            content_md=f'![own](media-key://{own_path})',
        )
        Post.objects.create(
            author=self.user,
            board=self.board,
            title='second reference',
            content_md=f'![own](media-key://{own_path})',
        )
        self._auth(self.user)

        res = self.client.patch(
            reverse('post-detail-update-destroy', kwargs={'post_id': post.id}),
            {'content_md': 'clean'},
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        delete_files.assert_not_called()

    @patch('boards.views.posts.delete_files')
    def test_draft_referenced_own_markdown_media_is_not_deleted(self, delete_files):
        own_path = f"uploads/2025/01/01/{self.user.id}/draft.png"
        post = Post.objects.create(
            author=self.user,
            board=self.board,
            title='published reference',
            content_md=f'![own](media-key://{own_path})',
        )
        Draft.objects.create(
            author=self.user,
            board=self.board,
            content_md=f'![own](media-key://{own_path})',
        )
        self._auth(self.user)

        res = self.client.patch(
            reverse('post-detail-update-destroy', kwargs={'post_id': post.id}),
            {'content_md': 'clean'},
            format='json',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        delete_files.assert_not_called()


class CategoryLatestPostTest(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username='u', email='u@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.category = Category.objects.create(name='Cat')
        self.board = Board.objects.create(name='Public Board', category=self.category)

    def _category_boards(self):
        res = self.client.get(reverse('category-list-list'))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn('categories', res.data)
        category_data = next(
            item for item in res.data['categories']
            if item['category'] == self.category.name
        )
        return category_data['boards']

    def test_category_boards_include_latest_post_created_at(self):
        post = Post.objects.create(
            author=self.user,
            board=self.board,
            title='visible',
            content_md='x',
        )
        created_at = timezone.now().replace(microsecond=0)
        Post.objects.filter(pk=post.pk).update(created_at=created_at)

        boards = self._category_boards()

        board_data = next(item for item in boards if item['id'] == self.board.id)
        self.assertEqual(parse_datetime(board_data['latest_post_created_at']), created_at)

    def test_category_latest_post_does_not_expose_unreadable_posts(self):
        staff_post = Post.objects.create(
            author=self.user,
            board=self.board,
            title='staff only',
            content_md='x',
            post_type=Post.PostType.STAFF_ONLY,
        )
        Post.objects.filter(pk=staff_post.pk).update(created_at=timezone.now())

        staff_board = Board.objects.create(name='Staff Board', category=self.category)
        Board.objects.filter(pk=staff_board.pk).update(read_permission='staff')
        staff_board_post = Post.objects.create(
            author=self.user,
            board=staff_board,
            title='private board',
            content_md='x',
        )
        Post.objects.filter(pk=staff_board_post.pk).update(created_at=timezone.now())

        boards = self._category_boards()

        public_board = next(item for item in boards if item['id'] == self.board.id)
        private_board = next(item for item in boards if item['id'] == staff_board.id)
        self.assertIsNone(public_board['latest_post_created_at'])
        self.assertIsNone(private_board['latest_post_created_at'])

    def test_category_total_count_does_not_include_unreadable_posts(self):
        Post.objects.create(
            author=self.user,
            board=self.board,
            title='public',
            content_md='x',
        )
        Post.objects.create(
            author=self.user,
            board=self.board,
            title='staff only',
            content_md='x',
            post_type=Post.PostType.STAFF_ONLY,
        )
        staff_board = Board.objects.create(name='Staff Board', category=self.category)
        Board.objects.filter(pk=staff_board.pk).update(read_permission='staff')
        Post.objects.create(
            author=self.user,
            board=staff_board,
            title='private board',
            content_md='x',
        )

        res = self.client.get(reverse('category-list-list'))

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['total_post_count'], 1)

    def test_category_boards_include_post_permission(self):
        staff_post_board = Board.objects.create(
            name='Staff Write Board',
            category=self.category,
            post_permission='staff',
        )

        boards = self._category_boards()

        public_board = next(item for item in boards if item['id'] == self.board.id)
        staff_board = next(item for item in boards if item['id'] == staff_post_board.id)
        self.assertEqual(public_board['post_permission'], 'all')
        self.assertEqual(staff_board['post_permission'], 'staff')


@override_settings(USE_LOCAL_STORAGE=True, MEDIA_URL='/media/')
class BoardPostOGPreviewTest(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username='oguser', email='og@example.com', password='password123',
            is_verified=True, is_active=True,
        )
        self.category = Category.objects.create(name='OG Category')
        self.board = Board.objects.create(name='Public Board', category=self.category)

    def _url(self, board_id, post_id):
        return reverse('board-post-og', kwargs={'board_id': board_id, 'post_id': post_id})

    def _create_post(self, **kwargs):
        data = {
            'author': self.user,
            'board': self.board,
            'title': 'Public title',
            'content_md': '',
            'post_type': Post.PostType.DEFAULT,
        }
        data.update(kwargs)
        return Post.objects.create(**data)

    def assertDefaultOG(self, response):
        self.assertContains(response, '<meta property="og:title" content="JBIG">')
        self.assertContains(response, '<meta property="og:description" content="Data are profoundly dumb.">')
        self.assertContains(response, '<meta property="og:image" content="https://jbig.co.kr/JBIG-logo-1200x630.png">')

    def test_public_default_post_returns_post_title_and_jbig_description(self):
        post = self._create_post(title='Visible post')

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertEqual(response['Content-Type'], 'text/html; charset=utf-8')
        self.assertContains(response, '<meta property="og:title" content="Visible post">')
        self.assertContains(response, '<meta property="og:description" content="JBIG">')
        self.assertContains(response, '<meta name="twitter:card" content="summary_large_image">')

    def test_staff_only_post_falls_back_without_title(self):
        post = self._create_post(title='staff secret', post_type=Post.PostType.STAFF_ONLY)

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertDefaultOG(response)
        self.assertNotContains(response, 'staff secret')

    def test_justification_post_falls_back_without_title(self):
        post = self._create_post(title='justification secret', post_type=Post.PostType.JUSTIFICATION_LETTER)

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertDefaultOG(response)
        self.assertNotContains(response, 'justification secret')

    def test_staff_read_board_post_falls_back_without_title(self):
        staff_board = Board.objects.create(name='Staff Board', category=self.category)
        Board.objects.filter(id=staff_board.id).update(read_permission='staff')
        staff_board.refresh_from_db()
        post = self._create_post(board=staff_board, title='private board secret')

        response = self.client.get(self._url(staff_board.id, post.id))

        self.assertDefaultOG(response)
        self.assertNotContains(response, 'private board secret')

    def test_attachment_image_is_selected(self):
        post = self._create_post(
            content_md=f'![body](media-key://uploads/2026/01/01/{self.user.id}/body.jpg)',
            attachment_paths=[{
                'path': f'uploads/2026/01/01/{self.user.id}/attached.png',
                'name': 'attached.png',
            }],
        )

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertContains(
            response,
            f'<meta property="og:image" content="/media/uploads/2026/01/01/{self.user.id}/attached.png">',
        )
        self.assertNotContains(response, f'/media/uploads/2026/01/01/{self.user.id}/body.jpg')

    def test_markdown_image_is_selected(self):
        post = self._create_post(
            content_md=f'Intro\n\n![preview](media-key://uploads/2026/01/02/{self.user.id}/body.webp)',
        )

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertContains(
            response,
            f'<meta property="og:image" content="/media/uploads/2026/01/02/{self.user.id}/body.webp">',
        )

    def test_missing_image_falls_back_to_default_logo(self):
        post = self._create_post()

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertContains(response, '<meta property="og:image" content="https://jbig.co.kr/JBIG-logo-1200x630.png">')

    def test_title_is_html_escaped(self):
        post = self._create_post(title='<script>"&')

        response = self.client.get(self._url(self.board.id, post.id))

        self.assertContains(response, '<meta property="og:title" content="&lt;script&gt;&quot;&amp;">')
        self.assertNotContains(response, '<meta property="og:title" content="<script>"&">')

    def test_og_endpoint_does_not_increment_views(self):
        post = self._create_post(views=7)

        self.client.get(self._url(self.board.id, post.id))

        post.refresh_from_db()
        self.assertEqual(post.views, 7)

    def test_board_post_mismatch_falls_back_to_default_og(self):
        other_board = Board.objects.create(name='Other Board', category=self.category)
        post = self._create_post(title='wrong board title')

        response = self.client.get(self._url(other_board.id, post.id))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertDefaultOG(response)
        self.assertNotContains(response, 'wrong board title')


class CommentTreeIsLikedPerfTest(APITestCase):
    """상세 댓글 트리의 isLiked 를 트리 전체 1쿼리로 선계산 → 댓글 수와
    무관하게 상세 조회 쿼리 수가 일정한지(N+1 회귀 감지) 검증."""

    def setUp(self):
        from .models import Category, Board, Post
        self.category = Category.objects.create(name='ItLike Cat')
        self.board = Board.objects.create(name='ItLike Board', category=self.category)
        self.user = User.objects.create_user(
            username='ituser', email='ituser@example.com', password='password123',
            is_verified=True, is_active=True,
        )
        token = RefreshToken.for_user(self.user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        self.post = Post.objects.create(
            author=self.user, board=self.board, title='ItLike', content_md='x',
        )
        self.url = reverse('post-detail-update-destroy', kwargs={'post_id': self.post.id})

    def _add_liked_comments(self, n):
        from .models import Comment, CommentLike
        for i in range(n):
            c = Comment.objects.create(post=self.post, author=self.user, content=f'c{i}')
            CommentLike.objects.create(user=self.user, comment=c)

    def test_detail_query_count_constant_with_comment_growth(self):
        self._add_liked_comments(2)
        with CaptureQueriesContext(connection) as ctx_small:
            self.client.get(self.url)

        self._add_liked_comments(8)  # 총 10개
        with CaptureQueriesContext(connection) as ctx_large:
            self.client.get(self.url)

        self.assertEqual(
            len(ctx_small.captured_queries), len(ctx_large.captured_queries),
            f"댓글 트리 isLiked N+1 회귀: 2댓글={len(ctx_small.captured_queries)}쿼리, "
            f"10댓글={len(ctx_large.captured_queries)}쿼리",
        )

    def test_isliked_values_are_correct(self):
        """일괄 계산이 정확한 값을 주는지: 내가 누른 댓글만 isLiked=True."""
        from .models import Comment, CommentLike
        liked = Comment.objects.create(post=self.post, author=self.user, content='liked')
        CommentLike.objects.create(user=self.user, comment=liked)
        not_liked = Comment.objects.create(post=self.post, author=self.user, content='not')

        res = self.client.get(self.url)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        by_id = {c['id']: c for c in res.data['comments']}
        self.assertTrue(by_id[liked.id]['isLiked'])
        self.assertFalse(by_id[not_liked.id]['isLiked'])


@override_settings(USE_LOCAL_STORAGE=True, MEDIA_URL='/media/')
class MemberBoardAndAttachmentGateTest(APITestCase):
    """회원전용(member) 게시판 접근 게이트 + 첨부 다운로드 게이트 검증."""

    def setUp(self):
        self.member = User.objects.create_user(
            username='member', email='member@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.staff = User.objects.create_user(
            username='staff', email='staff@example.com', password='pw',
            is_verified=True, is_active=True, is_staff=True,
        )
        self.category = Category.objects.create(name='Cat')
        self.public_board = Board.objects.create(name='공개', category=self.category, read_permission='all')
        self.member_board = Board.objects.create(name='회원전용', category=self.category, read_permission='member')

        self.file_key = f'uploads/2026/07/03/{self.member.id}/doc.pdf'
        self.member_post = Post.objects.create(
            author=self.member, board=self.member_board,
            title='자료', content_md='x',
            attachment_paths=[{'path': self.file_key, 'name': 'doc.pdf'}],
        )
        self.public_post = Post.objects.create(
            author=self.member, board=self.public_board,
            title='공개글', content_md='x',
            attachment_paths=[{'path': self.file_key, 'name': 'doc.pdf'}],
        )

    def _auth(self, user):
        token = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def test_member_board_read_permission_stays_member_after_save(self):
        """Board.save()가 read_permission을 board_type 기준으로 덮어쓰지 않아야 한다."""
        self.member_board.name = '회원전용-수정'
        self.member_board.save()
        self.member_board.refresh_from_db()
        self.assertEqual(self.member_board.read_permission, 'member')

    def test_anonymous_cannot_list_member_board(self):
        self.client.credentials()  # 비로그인
        res = self.client.get(reverse('post-list-create', kwargs={'board_id': self.member_board.id}))
        # 비로그인은 차단(DRF는 인증 실패 시 401을 반환한다).
        self.assertIn(res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_member_can_list_member_board(self):
        self._auth(self.member)
        res = self.client.get(reverse('post-list-create', kwargs={'board_id': self.member_board.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def test_member_board_attachment_is_gated_public_is_not(self):
        self._auth(self.member)
        with patch('boards.serializers.get_s3_client') as get_s3:
            get_s3.return_value.head_object.return_value = {'ContentLength': 123}
            member_detail = self.client.get(
                reverse('post-detail-update-destroy', kwargs={'post_id': self.member_post.id})
            )
            public_detail = self.client.get(
                reverse('post-detail-update-destroy', kwargs={'post_id': self.public_post.id})
            )
        m_att = member_detail.data['attachment_paths'][0]
        p_att = public_detail.data['attachment_paths'][0]
        self.assertTrue(m_att['gated'])
        self.assertIn('/attachments/0/download/', m_att['url'])
        self.assertFalse(p_att['gated'])
        self.assertEqual(p_att['url'], f'/media/{self.file_key}')

    def test_download_endpoint_blocks_anonymous_for_member_board(self):
        self.client.credentials()
        res = self.client.get(reverse('post-attachment-download',
                                      kwargs={'post_id': self.member_post.id, 'index': 0}))
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_download_endpoint_streams_for_member(self):
        import os as _os
        # 로컬 스토리지 모드에서 실제 파일을 생성해 스트리밍 확인
        from django.conf import settings as dj_settings
        path = _os.path.join(dj_settings.MEDIA_ROOT, self.file_key)
        _os.makedirs(_os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(b'%PDF-1.4 test')
        try:
            self._auth(self.member)
            res = self.client.get(reverse('post-attachment-download',
                                          kwargs={'post_id': self.member_post.id, 'index': 0}))
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertEqual(b''.join(res.streaming_content), b'%PDF-1.4 test')
            self.assertIn('attachment', res['Content-Disposition'])
        finally:
            if _os.path.exists(path):
                _os.remove(path)

    def test_admin_board_update_requires_staff(self):
        self._auth(self.member)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': self.public_board.id}),
            {'read_permission': 'member'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_can_update_board_read_permission(self):
        self._auth(self.staff)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': self.public_board.id}),
            {'read_permission': 'member'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.public_board.refresh_from_db()
        self.assertEqual(self.public_board.read_permission, 'member')

    def test_admin_board_update_rejects_invalid_value(self):
        self._auth(self.staff)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': self.public_board.id}),
            {'read_permission': 'everyone'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_anonymous_cannot_read_comments_on_member_board(self):
        """글을 못 보는 사용자가 댓글 API로 내용을 우회 조회하지 못해야 한다."""
        Comment.objects.create(post=self.member_post, author=self.member, content='비밀 댓글')
        self.client.credentials()  # 비로그인
        res = self.client.get(reverse('comment-list-create', kwargs={'post_id': self.member_post.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        results = res.data['results'] if isinstance(res.data, dict) else res.data
        self.assertEqual(len(results), 0)

    def test_member_can_read_comments_on_member_board(self):
        Comment.objects.create(post=self.member_post, author=self.member, content='회원 댓글')
        self._auth(self.member)
        res = self.client.get(reverse('comment-list-create', kwargs={'post_id': self.member_post.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        results = res.data['results'] if isinstance(res.data, dict) else res.data
        self.assertEqual(len(results), 1)

    def test_anonymous_cannot_create_comment_on_member_board(self):
        self.client.credentials()
        res = self.client.post(
            reverse('comment-list-create', kwargs={'post_id': self.member_post.id}),
            {'content': '비회원 댓글'}, format='json',
        )
        # 게시글 존재 자체를 숨기기 위해 404
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)

    def test_private_post_types_attachments_are_gated_on_public_board(self):
        """공개 게시판이라도 사유서/스태프전용 글의 첨부는 게이트되어야 한다."""
        justification = Post.objects.create(
            author=self.member, board=self.public_board,
            title='사유서', content_md='x',
            post_type=Post.PostType.JUSTIFICATION_LETTER,
            attachment_paths=[{'path': self.file_key, 'name': 'doc.pdf'}],
        )
        self._auth(self.member)  # 작성자
        with patch('boards.serializers.get_s3_client') as get_s3:
            get_s3.return_value.head_object.return_value = {'ContentLength': 1}
            res = self.client.get(
                reverse('post-detail-update-destroy', kwargs={'post_id': justification.id})
            )
        att = res.data['attachment_paths'][0]
        self.assertTrue(att['gated'])
        self.assertIn('/download/', att['url'])

    def test_justification_author_can_download_even_if_board_is_staff_read(self):
        """다운로드 게이트가 IsBoardReadable의 사유서 우회와 일관되어야 한다."""
        import os as _os
        from django.conf import settings as dj_settings
        staff_board = Board.objects.create(
            name='사유서', category=self.category,
            board_type=Board.BoardType.JUSTIFICATION_LETTER, read_permission='staff',
        )
        justification = Post.objects.create(
            author=self.member, board=staff_board,
            title='사유서', content_md='x',
            post_type=Post.PostType.JUSTIFICATION_LETTER,
            attachment_paths=[{'path': self.file_key, 'name': 'doc.pdf'}],
        )
        path = _os.path.join(dj_settings.MEDIA_ROOT, self.file_key)
        _os.makedirs(_os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(b'letter')
        try:
            self._auth(self.member)  # 작성자(비스태프)
            res = self.client.get(reverse('post-attachment-download',
                                          kwargs={'post_id': justification.id, 'index': 0}))
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            # 응답을 끝까지 읽어 파일 스트림을 닫는다(시작 안 한 스트림은 close 로 안 닫혀 윈도우에서 파일 삭제가 실패)
            self.assertEqual(b''.join(res.streaming_content), b'letter')
            # 타인은 차단
            other = User.objects.create_user(
                username='other2', email='other2@example.com', password='pw',
                is_verified=True, is_active=True,
            )
            self._auth(other)
            res = self.client.get(reverse('post-attachment-download',
                                          kwargs={'post_id': justification.id, 'index': 0}))
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        finally:
            if _os.path.exists(path):
                _os.remove(path)

    def test_member_cannot_like_post_on_staff_board(self):
        staff_read_board = Board.objects.create(
            name='스태프자료', category=self.category, read_permission='staff',
        )
        staff_post = Post.objects.create(
            author=self.staff, board=staff_read_board, title='s', content_md='x',
        )
        self._auth(self.member)
        res = self.client.post(reverse('post-like', kwargs={'post_id': staff_post.id}))
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)

    def test_justification_board_read_is_locked_to_author(self):
        """사유서형 게시판은 글 단위 잠금이 전제라 조회 범위를 author로만 둘 수 있다."""
        letter_board = Board.objects.create(
            name='사유서제출', category=self.category,
            board_type=Board.BoardType.JUSTIFICATION_LETTER, read_permission='author',
        )
        self._auth(self.staff)
        for bad in ('all', 'member', 'staff'):
            res = self.client.patch(
                reverse('admin-board-update', kwargs={'board_id': letter_board.id}),
                {'read_permission': bad}, format='json',
            )
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': letter_board.id}),
            {'read_permission': 'author'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def test_admin_can_update_post_and_comment_permission(self):
        self._auth(self.staff)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': self.public_board.id}),
            {'post_permission': 'staff', 'comment_permission': 'staff'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.public_board.refresh_from_db()
        self.assertEqual(self.public_board.post_permission, 'staff')
        self.assertEqual(self.public_board.comment_permission, 'staff')

    def test_post_permission_rejects_member_value(self):
        """작성/댓글 권한은 all/staff 2단계만 지원한다."""
        self._auth(self.staff)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': self.public_board.id}),
            {'post_permission': 'member'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_board_save_keeps_admin_assigned_permissions(self):
        """save()가 board_type 기반으로 post/comment 권한을 덮어쓰지 않아야 한다."""
        notice = Board.objects.create(
            name='공지', category=self.category, board_type=Board.BoardType.ADMIN,
            post_permission='all',
        )
        notice.name = '공지-수정'
        notice.save()
        notice.refresh_from_db()
        self.assertEqual(notice.post_permission, 'all')

    def test_photo_board_cannot_be_set_private(self):
        photo_board = Board.objects.create(
            name='사진첩', category=self.category, board_type=Board.BoardType.PHOTO_ALBUM,
        )
        self._auth(self.staff)
        res = self.client.patch(
            reverse('admin-board-update', kwargs={'board_id': photo_board.id}),
            {'read_permission': 'member'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_member_board_content_image_is_tokenized(self):
        """회원전용 게시판 글의 본문 인라인 이미지는 서명 토큰 스트림 URL로 바뀌어야 한다."""
        img_key = f'uploads/2026/07/03/{self.member.id}/pic.png'
        post = Post.objects.create(
            author=self.member, board=self.member_board,
            title='이미지글', content_md=f'![img](media-key://{img_key})',
        )
        self._auth(self.member)
        with patch('boards.serializers.get_s3_client') as get_s3:
            get_s3.return_value.head_object.return_value = {'ContentLength': 1}
            res = self.client.get(
                reverse('post-detail-update-destroy', kwargs={'post_id': post.id})
            )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        content = res.data['content_md']
        self.assertIn('/api/media/stream/?token=', content)
        self.assertNotIn('/media/uploads/', content)

    def test_public_board_content_image_stays_public(self):
        """공개 게시판 일반 글의 본문 이미지는 공개 URL을 유지하고 토큰화하지 않는다."""
        img_key = f'uploads/2026/07/03/{self.member.id}/pic.png'
        post = Post.objects.create(
            author=self.member, board=self.public_board,
            title='공개이미지글', content_md=f'![img](media-key://{img_key})',
        )
        self._auth(self.member)
        with patch('boards.serializers.get_s3_client') as get_s3:
            get_s3.return_value.head_object.return_value = {'ContentLength': 1}
            res = self.client.get(
                reverse('post-detail-update-destroy', kwargs={'post_id': post.id})
            )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        content = res.data['content_md']
        self.assertIn(f'/media/{img_key}', content)
        self.assertNotIn('media/stream', content)

    def test_media_stream_valid_token_streams_bytes(self):
        """유효한 토큰이면 200과 함께 실제 로컬 파일 바이트가 스트리밍되어야 한다."""
        import os as _os
        from django.conf import settings as dj_settings
        from boards.views import make_media_stream_token
        img_key = f'uploads/2026/07/03/{self.member.id}/pic.png'
        path = _os.path.join(dj_settings.MEDIA_ROOT, img_key)
        _os.makedirs(_os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(b'\x89PNG test bytes')
        try:
            token = make_media_stream_token(img_key)
            res = self.client.get(reverse('media-stream'), {'token': token})
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertEqual(b''.join(res.streaming_content), b'\x89PNG test bytes')
            self.assertEqual(res['Content-Disposition'], 'inline')
        finally:
            if _os.path.exists(path):
                _os.remove(path)

    def test_media_stream_tampered_or_missing_token_is_forbidden(self):
        from boards.views import make_media_stream_token
        img_key = f'uploads/2026/07/03/{self.member.id}/pic.png'
        token = make_media_stream_token(img_key)
        # 변조된 토큰
        tampered = token[:-2] + 'xx'
        res = self.client.get(reverse('media-stream'), {'token': tampered})
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        # 토큰 누락
        res = self.client.get(reverse('media-stream'))
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_media_stream_wrong_salt_token_is_forbidden(self):
        """다른 salt로 서명한 토큰은 위조로 간주되어 403이어야 한다."""
        from django.core import signing
        img_key = f'uploads/2026/07/03/{self.member.id}/pic.png'
        forged = signing.dumps({'key': img_key}, salt='other')
        res = self.client.get(reverse('media-stream'), {'token': forged})
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_initial_visibility_public_name_matching(self):
        """초기 공개범위 마이그레이션의 토큰 매칭이 표기 변형을 견디는지."""
        from importlib import import_module
        mod = import_module('boards.migrations.0048_set_initial_board_visibility')
        for name in ['자유게시판', '자랑게시판', '논문리뷰', '논문 리뷰',
                     '스터디/소모임 홍보', '스터디 홍보', '소모임 홍보']:
            self.assertTrue(mod._is_public(name), f'{name} 은 공개여야 함')
        for name in ['자료게시판', '공지사항', '교안', '퀴즈', '족보', '홍보의 정석 후기']:
            self.assertFalse(mod._is_public(name), f'{name} 은 회원전용이어야 함')


class AuthorBoardScopeTest(APITestCase):
    """'author'(본인+스태프) 조회 범위 게시판의 접근 규칙 검증."""

    def setUp(self):
        self.member_a = User.objects.create_user(
            username='authorA', email='authorA@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.member_b = User.objects.create_user(
            username='authorB', email='authorB@example.com', password='pw',
            is_verified=True, is_active=True,
        )
        self.staff = User.objects.create_user(
            username='authorStaff', email='authorStaff@example.com', password='pw',
            is_verified=True, is_active=True, is_staff=True,
        )
        self.category = Category.objects.create(name='AuthorCat')
        self.board = Board.objects.create(
            name='건의함', category=self.category, read_permission='author',
        )
        # 과거 공개 범위 시절 남은 DEFAULT 글도 author 게시판에선 소급 잠긴다.
        self.post_a = Post.objects.create(
            author=self.member_a, board=self.board, title='A의 건의', content_md='x',
        )
        self.post_b = Post.objects.create(
            author=self.member_b, board=self.board, title='B의 건의', content_md='x',
        )

    def _auth(self, user):
        token = RefreshToken.for_user(user)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')

    def test_anonymous_cannot_enter_author_board(self):
        self.client.credentials()
        res = self.client.get(reverse('post-list-create', kwargs={'board_id': self.board.id}))
        self.assertIn(res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_member_sees_only_own_posts_in_list(self):
        self._auth(self.member_a)
        res = self.client.get(reverse('post-list-create', kwargs={'board_id': self.board.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        titles = [p['title'] for p in res.data['results']]
        self.assertEqual(titles, ['A의 건의'])

    def test_staff_sees_all_posts_in_list(self):
        self._auth(self.staff)
        res = self.client.get(reverse('post-list-create', kwargs={'board_id': self.board.id}))
        titles = {p['title'] for p in res.data['results']}
        self.assertEqual(titles, {'A의 건의', 'B의 건의'})

    def test_member_cannot_read_others_post_detail(self):
        self._auth(self.member_b)
        res = self.client.get(
            reverse('post-detail-update-destroy', kwargs={'post_id': self.post_a.id})
        )
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_author_and_staff_can_read_post_detail(self):
        self._auth(self.member_a)
        res = self.client.get(
            reverse('post-detail-update-destroy', kwargs={'post_id': self.post_a.id})
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self._auth(self.staff)
        res = self.client.get(
            reverse('post-detail-update-destroy', kwargs={'post_id': self.post_a.id})
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def test_new_post_in_author_board_is_stamped_private(self):
        """author 게시판에서 작성된 글은 글 단위 잠금(post_type)이 스탬프되어야 한다."""
        self._auth(self.member_a)
        res = self.client.post(
            reverse('post-list-create', kwargs={'board_id': self.board.id}),
            {'title': '새 건의', 'content_md': '본문'}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        post = Post.objects.get(board=self.board, title='새 건의')
        self.assertEqual(post.post_type, Post.PostType.JUSTIFICATION_LETTER)

    def test_others_posts_hidden_from_all_posts_list(self):
        self._auth(self.member_b)
        res = self.client.get(reverse('all-posts-list'))
        titles = {p['title'] for p in (res.data['results'] if isinstance(res.data, dict) else res.data)}
        self.assertNotIn('A의 건의', titles)
        self.assertIn('B의 건의', titles)

    def test_others_posts_hidden_from_search_queryset(self):
        # 검색 뷰의 REGEXP_REPLACE는 SQLite에 없어 API 호출 대신 쿼리셋 규칙만 검증한다.
        # (검색 뷰는 이제 동일한 readable_for_user를 사용한다)
        readable = Post.objects.readable_for_user(self.member_b)
        titles = set(readable.values_list('title', flat=True))
        self.assertNotIn('A의 건의', titles)
        self.assertIn('B의 건의', titles)

    def test_attachment_download_gated_by_author_scope(self):
        file_key = f'uploads/2026/07/03/{self.member_a.id}/doc.pdf'
        Post.objects.filter(pk=self.post_a.pk).update(
            attachment_paths=[{'path': file_key, 'name': 'doc.pdf'}]
        )
        self._auth(self.member_b)
        res = self.client.get(reverse('post-attachment-download',
                                      kwargs={'post_id': self.post_a.id, 'index': 0}))
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)


class PopularPostListTest(APITestCase):
    """대문 인기 글: 기준별 정렬, 최근 N일, 읽기 권한, 반응 0 글 제외."""

    def setUp(self):
        self.users = [
            User.objects.create_user(
                username=f'pop{i}', email=f'pop{i}@example.com', password='pw',
                is_verified=True, is_active=True,
            )
            for i in range(3)
        ]
        self.category = Category.objects.create(name='PopCat')
        self.board = Board.objects.create(name='자유', category=self.category)
        self.author_board = Board.objects.create(
            name='건의함', category=self.category, read_permission='author',
        )
        self.liked = self._post('좋아요 많은 글', likes=3, comments=0, views=10)
        self.commented = self._post('댓글 많은 글', likes=1, comments=2, views=5)
        self.viewed = self._post('조회 많은 글', likes=0, comments=0, views=99)
        self.quiet = self._post('반응 없는 글', likes=0, comments=0, views=0)
        self.old = self._post('오래된 글', likes=3, comments=3, views=500)
        Post.objects.filter(pk=self.old.pk).update(created_at=timezone.now() - timezone.timedelta(days=100))
        self.hidden = self._post('남의 건의', likes=3, comments=3, views=500, board=self.author_board)

    def _post(self, title, likes, comments, views, board=None):
        post = Post.objects.create(
            author=self.users[0], board=board or self.board, title=title, content_md='x', views=views,
        )
        for user in self.users[:likes]:
            post.likes.add(user)
        for _ in range(comments):
            Comment.objects.create(post=post, author=self.users[1], content='c')
        return post

    def _titles(self, **params):
        res = self.client.get(reverse('popular-posts-list'), params)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return [p['title'] for p in res.data['results']]

    def test_sorts_by_each_metric_and_skips_zero(self):
        self.assertEqual(self._titles(sort='likes'), ['좋아요 많은 글', '댓글 많은 글'])
        self.assertEqual(self._titles(sort='comments'), ['댓글 많은 글'])
        self.assertEqual(self._titles(sort='views'), ['조회 많은 글', '좋아요 많은 글', '댓글 많은 글'])

    def test_unknown_sort_falls_back_to_likes(self):
        self.assertEqual(self._titles(sort='nope'), self._titles(sort='likes'))

    def test_recent_window_and_limit(self):
        self.assertNotIn('오래된 글', self._titles(sort='views'))
        self.assertIn('오래된 글', self._titles(sort='views', days=120))
        self.assertEqual(len(self._titles(sort='views', limit=1)), 1)
        # 범위 밖 값은 경계로 맞추고, 숫자가 아니면 기본값
        self.assertEqual(len(self._titles(sort='views', limit=0)), 1)
        self.assertEqual(len(self._titles(sort='views', limit='x', days='y')), 3)

    def test_respects_read_permission(self):
        self.assertNotIn('남의 건의', self._titles(sort='views'))
        token = RefreshToken.for_user(self.users[2])
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        self.assertNotIn('남의 건의', self._titles(sort='views'))

    def test_counts_in_response(self):
        res = self.client.get(reverse('popular-posts-list'), {'sort': 'likes'})
        first = res.data['results'][0]
        self.assertEqual(first['likes_count'], 3)
        self.assertEqual(first['views'], 10)


class QueryCountScalingTest(APITestCase):
    """댓글, 게시판, 설정 API 의 쿼리 수가 데이터 양에 따라 늘지 않는지(N+1) 확인한다."""

    def setUp(self):
        self.users = [
            User.objects.create_user(
                username=f'qc{i}', email=f'qc{i}@jbnu.ac.kr', password='pw',
                is_verified=True, is_active=True,
            )
            for i in range(4)
        ]
        self.category = Category.objects.create(name='QC')
        self.board = Board.objects.create(name='QC board', category=self.category)
        self.post = Post.objects.create(author=self.users[0], board=self.board, title='t', content_md='x')

    def _add_comments(self, n):
        for i in range(n):
            parent = Comment.objects.create(post=self.post, author=self.users[i % 4], content='c')
            reply = Comment.objects.create(post=self.post, author=self.users[(i + 1) % 4], content='r', parent=parent)
            parent.likes.add(self.users[0])
            reply.likes.add(self.users[1])

    def _count(self, url):
        with CaptureQueriesContext(connection) as ctx:
            res = self.client.get(url)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return len(ctx.captured_queries)

    def _assert_flat(self, urls):
        self._add_comments(2)
        small = {u: self._count(u) for u in urls}
        self._add_comments(8)
        Board.objects.create(name='QC board 2', category=Category.objects.create(name='QC2'))
        large = {u: self._count(u) for u in urls}
        self.assertEqual(small, large)

    def test_anonymous_counts_do_not_grow(self):
        self._assert_flat([
            reverse('comment-list-create', kwargs={'post_id': self.post.id}),
            reverse('post-detail-update-destroy', kwargs={'post_id': self.post.id}),
            reverse('user-comments', kwargs={'user_id': 'qc0'}),
            reverse('board-list'),
        ])

    def test_member_counts_do_not_grow(self):
        token = RefreshToken.for_user(self.users[0])
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        self._assert_flat([
            reverse('comment-list-create', kwargs={'post_id': self.post.id}),
            reverse('post-detail-update-destroy', kwargs={'post_id': self.post.id}),
            reverse('user-comments', kwargs={'user_id': 'qc0'}),
        ])

    def test_comment_tree_and_like_state(self):
        self._add_comments(1)
        token = RefreshToken.for_user(self.users[0])
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token.access_token}')
        res = self.client.get(reverse('comment-list-create', kwargs={'post_id': self.post.id}))
        top = res.data['results'][0]
        self.assertTrue(top['isLiked'])
        self.assertEqual(top['likes'], 1)
        self.assertEqual(len(top['children']), 1)
        self.assertFalse(top['children'][0]['isLiked'])
        self.assertEqual(top['children'][0]['likes'], 1)

    def test_site_settings_single_query(self):
        from jbig_backend.models import SiteSettings
        SiteSettings.set('jbig_email', 'a@jbnu.ac.kr')
        SiteSettings.set('quiz_url', 'https://example.com/q')
        with CaptureQueriesContext(connection) as ctx:
            res = self.client.get('/api/settings/')
        self.assertEqual(len(ctx.captured_queries), 1)
        self.assertEqual(res.data['jbig_email'], 'a@jbnu.ac.kr')
        self.assertEqual(res.data['quiz_url'], '')  # 퀴즈 주소는 로그인한 회원에게만



class ExistingDefectFixTest(APITestCase):
    """알림, 팝업의 글 읽기 권한, 탈퇴 글쓴이 글 좋아요, 임시저장 게시판 해제, 미디어 캐시 수명."""

    def setUp(self):
        self.member = User.objects.create_user(
            username='fixm', email='fixm@jbnu.ac.kr', password='pw', is_verified=True, is_active=True,
        )
        self.writer = User.objects.create_user(
            username='fixw', email='fixw@jbnu.ac.kr', password='pw', is_verified=True, is_active=True,
        )
        self.category = Category.objects.create(name='FixCat')
        self.board = Board.objects.create(name='자랑게시판', category=self.category)
        self.post = Post.objects.create(author=self.writer, board=self.board, title='공개 글', content_md='x')

    def _auth(self, user):
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {RefreshToken.for_user(user).access_token}')

    def test_notifications_hide_posts_no_longer_readable(self):
        Notification.objects.create(recipient=self.member, actor=self.writer, notification_type=1, post=self.post)
        other_board = Board.objects.create(name='free', category=self.category)
        other_post = Post.objects.create(author=self.writer, board=other_board, title='other', content_md='x')
        Notification.objects.create(recipient=self.member, actor=self.writer, notification_type=1, post=other_post)
        self._auth(self.member)
        res = self.client.get(reverse('notification-list'))
        self.assertEqual(len(res.data['results'] if isinstance(res.data, dict) else res.data), 2)
        self.assertEqual(self.client.get(reverse('notification-unread-count')).data['unread_count'], 2)
        # 게시판을 운영진 전용으로 바꾸면 그 글의 알림은 회원에게서 빠지고, 글 없는 알림은 남는다
        Board.objects.filter(pk=self.board.pk).update(read_permission='staff')
        res = self.client.get(reverse('notification-list'))
        items = res.data['results'] if isinstance(res.data, dict) else res.data
        self.assertEqual([n['post_title'] for n in items], ['other'])
        self.assertEqual(len(items), 1)
        self.assertEqual(self.client.get(reverse('notification-unread-count')).data['unread_count'], 1)

    def test_popup_from_post_follows_post_read_permission(self):
        from jbig_backend.models import Popup
        now = timezone.now()
        Popup.objects.create(source_post=self.post, title='자랑', content='요약',
                             start_date=now - timezone.timedelta(days=1), end_date=now + timezone.timedelta(days=1))
        Popup.objects.create(title='수동 공지', content='x',
                             start_date=now - timezone.timedelta(days=1), end_date=now + timezone.timedelta(days=1))
        titles = lambda: sorted(p['title'] for p in self.client.get('/api/popups/').data)
        self.assertEqual(titles(), ['수동 공지', '자랑'])
        Board.objects.filter(pk=self.board.pk).update(read_permission='member')
        self.assertEqual(titles(), ['수동 공지'])  # 비회원은 회원 전용 글의 팝업을 못 본다
        self._auth(self.member)
        self.assertEqual(titles(), ['수동 공지', '자랑'])

    def test_like_post_of_withdrawn_author(self):
        Post.objects.filter(pk=self.post.pk).update(author=None)
        self._auth(self.member)
        res = self.client.post(reverse('post-like', kwargs={'post_id': self.post.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['is_liked'])
        self.assertFalse(Notification.objects.exists())

    def test_draft_board_can_be_cleared_with_null(self):
        self._auth(self.member)
        url = reverse('draft-retrieve-create')
        self.client.post(url, {'board_id': self.board.id, 'title': 't', 'content_md': 'c'}, format='json')
        self.assertEqual(Draft.objects.get(author=self.member).board_id, self.board.id)
        self.client.post(url, {'title': 't2'}, format='json')  # 키가 없으면 그대로
        self.assertEqual(Draft.objects.get(author=self.member).board_id, self.board.id)
        self.client.post(url, {'board_id': None, 'title': 't3'}, format='json')  # null 이면 해제
        self.assertIsNone(Draft.objects.get(author=self.member).board_id)

    def test_media_cache_never_outlives_token(self):
        from io import BytesIO
        from boards.views import make_media_stream_token
        from boards.views.files import MEDIA_STREAM_TOKEN_MAX_AGE
        key = f'uploads/2026/11/21/{self.member.id}/photo.png'
        fake = lambda: (BytesIO(b'\x89PNG\r\n\x1a\n'), 'image/png', 8)
        token = make_media_stream_token(key)
        with patch('boards.views.files.get_file_stream', return_value=fake()):
            res = self.client.get(reverse('media-stream'), {'token': token})
        self.assertEqual(res['Cache-Control'], 'private, max-age=3600')
        b''.join(res.streaming_content)
        # 만료 10분 전에 받은 응답은 10분만 캐시
        issued = int(timezone.now().timestamp()) - (MEDIA_STREAM_TOKEN_MAX_AGE - 600)
        with patch('django.core.signing.time.time', return_value=issued):
            old_token = make_media_stream_token(key)
        with patch('boards.views.files.get_file_stream', return_value=fake()):
            res = self.client.get(reverse('media-stream'), {'token': old_token})
        max_age = int(res['Cache-Control'].split('max-age=')[1])
        self.assertTrue(590 <= max_age <= 600, max_age)
        b''.join(res.streaming_content)
